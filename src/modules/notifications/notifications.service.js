import crypto from 'node:crypto';
import { query, tx } from '../../database/db.js';
import { cache } from '../../common/cache.js';
import { encryptSecret } from '../../common/crypto.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';
import { renderTemplate } from './template-engine.js';
import {
  getActiveProviderConfig,
  getNotificationAdapter,
  signUnsubscribeToken,
  verifyNotificationWebhook,
  verifyUnsubscribeToken,
} from './providers.js';

const TEMPLATE_COLUMNS = `
  id, hotel_id, event_key, channel, language, subject, body,
  provider_template_id, variables, version, is_active, updated_by, updated_at
`;

const NOTIFICATION_COLUMNS = `
  id, hotel_id, event_key, channel, category, recipient_type, recipient_id,
  to_address, template_id, rendered_subject, rendered_body, status, skip_reason,
  provider, provider_ref, attempts, last_error, scheduled_for, sent_at,
  delivered_at, dedupe_key, created_at
`;

const PROVIDER_PUBLIC_COLUMNS = `
  id, hotel_id, channel, provider, from_name, from_address, is_active
`;

const CONSENT_TYPE_BY_CHANNEL = {
  email: 'marketing_email',
  sms: 'marketing_sms',
  whatsapp: 'marketing_whatsapp',
};

function clearNotifCache() {
  cache.deleteByPrefix('notif:');
}

// ==================== TEMPLATES ====================

export async function listTemplates({ hotelId, eventKey, channel } = {}) {
  const conditions = [];
  const params = [];
  if (hotelId) {
    params.push(hotelId);
    conditions.push(`(hotel_id = $${params.length} OR hotel_id IS NULL)`);
  }
  if (eventKey) {
    params.push(eventKey);
    conditions.push(`event_key = $${params.length}`);
  }
  if (channel) {
    params.push(channel);
    conditions.push(`channel = $${params.length}`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const { rows } = await query(
    `SELECT ${TEMPLATE_COLUMNS} FROM notification_templates ${where}
     ORDER BY event_key, channel, language, hotel_id NULLS LAST`,
    params
  );
  return rows;
}

export async function getTemplateById(id) {
  const { rows } = await query(
    `SELECT ${TEMPLATE_COLUMNS} FROM notification_templates WHERE id = $1`,
    [id]
  );
  if (rows.length === 0) throw new AppError(404, 'Notification template not found');
  return rows[0];
}

export async function createTemplate(data, actor) {
  let tpl;
  try {
    const { rows } = await query(
      `INSERT INTO notification_templates (
         hotel_id, event_key, channel, language, subject, body,
         provider_template_id, variables, version, is_active, updated_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,1,$9,$10)
       RETURNING ${TEMPLATE_COLUMNS}`,
      [
        data.hotel_id ?? null,
        data.event_key,
        data.channel,
        data.language,
        data.subject ?? null,
        data.body,
        data.provider_template_id ?? null,
        data.variables ? JSON.stringify(data.variables) : null,
        data.is_active,
        actor.id,
      ]
    );
    tpl = rows[0];
  } catch (err) {
    if (err?.code === '23505') {
      throw new AppError(409, 'Template already exists for this scope, event, channel, and language');
    }
    throw err;
  }
  clearNotifCache();
  await writeAuditLog({
    actorId: actor.id,
    action: 'notification_template.create',
    entity: 'notification_template',
    entityId: tpl.id,
    hotelId: tpl.hotel_id,
    meta: { event_key: tpl.event_key, channel: tpl.channel, language: tpl.language },
  });
  return tpl;
}

export async function updateTemplate(id, data, actor) {
  const existing = await getTemplateById(id);
  const { rows } = await query(
    `UPDATE notification_templates
     SET subject = $2, body = $3, provider_template_id = $4, variables = $5::jsonb,
         is_active = $6, version = version + 1, updated_by = $7, updated_at = NOW()
     WHERE id = $1
     RETURNING ${TEMPLATE_COLUMNS}`,
    [
      id,
      data.subject !== undefined ? data.subject : existing.subject,
      data.body ?? existing.body,
      data.provider_template_id !== undefined ? data.provider_template_id : existing.provider_template_id,
      data.variables !== undefined
        ? (data.variables ? JSON.stringify(data.variables) : null)
        : (existing.variables ? JSON.stringify(existing.variables) : null),
      data.is_active ?? existing.is_active,
      actor.id,
    ]
  );
  clearNotifCache();
  await writeAuditLog({
    actorId: actor.id,
    action: 'notification_template.update',
    entity: 'notification_template',
    entityId: id,
    hotelId: rows[0].hotel_id,
    meta: { version: rows[0].version },
  });
  return rows[0];
}

export async function deleteTemplate(id, actor) {
  const existing = await getTemplateById(id);
  await query(`DELETE FROM notification_templates WHERE id = $1`, [id]);
  clearNotifCache();
  await writeAuditLog({
    actorId: actor.id,
    action: 'notification_template.delete',
    entity: 'notification_template',
    entityId: id,
    hotelId: existing.hotel_id,
  });
}

export async function previewTemplate(id, variables) {
  const tpl = await getTemplateById(id);
  const escape = tpl.channel === 'email';
  return {
    subject: renderTemplate(tpl.subject, variables, { allowedVariables: tpl.variables, escape }),
    body: renderTemplate(tpl.body, variables, { allowedVariables: tpl.variables, escape }),
  };
}

export async function testSendTemplate(id, { to_address, variables }, actor) {
  const tpl = await getTemplateById(id);
  const rendered = await previewTemplate(id, variables);
  const adapter = getNotificationAdapter(tpl.channel);
  const config = await getActiveProviderConfig(tpl.hotel_id, tpl.channel);
  const res = await adapter.send({
    to: to_address,
    subject: rendered.subject,
    body: rendered.body,
    config,
    userId: tpl.channel === 'in_app' ? actor.id : null,
    title: rendered.subject,
  });
  return { ...rendered, delivery: res };
}

export async function resolveTemplate(hotelId, eventKey, channel, language = 'en') {
  const lang = (language || 'en').toLowerCase().slice(0, 2);
  const cacheKey = `notif:tpl:${hotelId || 'global'}:${eventKey}:${channel}:${lang}`;
  const cached = cache.get(cacheKey);
  if (cached !== undefined) return cached;

  const { rows } = await query(
    `SELECT ${TEMPLATE_COLUMNS}
     FROM notification_templates
     WHERE event_key = $2
       AND channel = $3
       AND is_active = TRUE
       AND (hotel_id = $1 OR hotel_id IS NULL)
       AND (language = $4 OR language = 'en')
     ORDER BY
       CASE WHEN hotel_id = $1 AND language = $4 THEN 1
            WHEN hotel_id = $1 AND language = 'en' THEN 2
            WHEN hotel_id IS NULL AND language = $4 THEN 3
            ELSE 4 END
     LIMIT 1`,
    [hotelId ?? null, eventKey, channel, lang]
  );
  const found = rows[0] ?? null;
  cache.set(cacheKey, found);
  return found;
}

// ==================== RULES ====================

export async function listRules({ hotelId, eventKey } = {}) {
  const conditions = [];
  const params = [];
  if (hotelId) {
    params.push(hotelId);
    conditions.push(`(hotel_id = $${params.length} OR hotel_id IS NULL)`);
  }
  if (eventKey) {
    params.push(eventKey);
    conditions.push(`event_key = $${params.length}`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const { rows } = await query(
    `SELECT id, hotel_id, event_key, channel, audience, audience_ref,
            category, delay_minutes, send_window, is_enabled
     FROM notification_rules ${where}
     ORDER BY event_key, channel, hotel_id NULLS LAST`,
    params
  );
  return rows;
}

export async function upsertRule(data, actor) {
  let row;
  if (data.id) {
    const { rows } = await query(
      `UPDATE notification_rules
       SET hotel_id = $2, event_key = $3, channel = $4, audience = $5, audience_ref = $6,
           category = $7, delay_minutes = $8, send_window = $9::jsonb, is_enabled = $10
       WHERE id = $1
       RETURNING id, hotel_id, event_key, channel, audience, audience_ref,
                 category, delay_minutes, send_window, is_enabled`,
      [
        data.id,
        data.hotel_id ?? null,
        data.event_key,
        data.channel,
        data.audience,
        data.audience_ref ?? null,
        data.category,
        data.delay_minutes,
        data.send_window ? JSON.stringify(data.send_window) : null,
        data.is_enabled,
      ]
    );
    if (rows.length === 0) throw new AppError(404, 'Notification rule not found');
    row = rows[0];
  } else {
    const { rows } = await query(
      `INSERT INTO notification_rules (
         hotel_id, event_key, channel, audience, audience_ref,
         category, delay_minutes, send_window, is_enabled
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)
       RETURNING id, hotel_id, event_key, channel, audience, audience_ref,
                 category, delay_minutes, send_window, is_enabled`,
      [
        data.hotel_id ?? null,
        data.event_key,
        data.channel,
        data.audience,
        data.audience_ref ?? null,
        data.category,
        data.delay_minutes,
        data.send_window ? JSON.stringify(data.send_window) : null,
        data.is_enabled,
      ]
    );
    row = rows[0];
  }
  clearNotifCache();
  await writeAuditLog({
    actorId: actor.id,
    action: 'notification_rule.upsert',
    entity: 'notification_rule',
    entityId: row.id,
    hotelId: row.hotel_id,
    meta: { event_key: row.event_key, channel: row.channel, is_enabled: row.is_enabled },
  });
  return row;
}

// ==================== PROVIDERS (secrets encrypted, write-only) ====================

export async function listProviders() {
  const { rows } = await query(
    `SELECT ${PROVIDER_PUBLIC_COLUMNS}
     FROM notification_providers
     ORDER BY channel, hotel_id NULLS FIRST`
  );
  return rows;
}

export async function upsertProvider(data, actor) {
  const encrypted = encryptSecret(JSON.stringify(data.config ?? {}));
  const { rows } = await query(
    `INSERT INTO notification_providers (
       hotel_id, channel, provider, config_encrypted, from_name, from_address, is_active
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT ((COALESCE(hotel_id, '00000000-0000-0000-0000-000000000000'::uuid)), channel) WHERE is_active
     DO UPDATE SET
       provider = EXCLUDED.provider,
       config_encrypted = EXCLUDED.config_encrypted,
       from_name = EXCLUDED.from_name,
       from_address = EXCLUDED.from_address,
       is_active = EXCLUDED.is_active
     RETURNING ${PROVIDER_PUBLIC_COLUMNS}`,
    [
      data.hotel_id ?? null,
      data.channel,
      data.provider,
      encrypted,
      data.from_name ?? null,
      data.from_address ?? null,
      data.is_active,
    ]
  );
  await writeAuditLog({
    actorId: actor.id,
    action: 'notification_provider.upsert',
    entity: 'notification_provider',
    entityId: rows[0].id,
    hotelId: rows[0].hotel_id,
    meta: { channel: data.channel, provider: data.provider },
  });
  return rows[0];
}

// ==================== CONSENT, SUPPRESSION, SEND WINDOW ====================

async function hasMarketingConsent(guestId, channel) {
  const consentType = CONSENT_TYPE_BY_CHANNEL[channel];
  if (!consentType || !guestId) return false;
  const { rows } = await query(
    `SELECT granted FROM guest_consents
     WHERE guest_id = $1 AND consent_type = $2
     ORDER BY created_at DESC, id DESC
     LIMIT 1`,
    [guestId, consentType]
  );
  return Boolean(rows[0]?.granted);
}

async function isSuppressed(channel, address) {
  if (!address) return false;
  const { rowCount } = await query(
    `SELECT 1 FROM suppression_list WHERE channel = $1 AND lower(address) = lower($2)`,
    [channel, address]
  );
  return rowCount > 0;
}

function computeScheduledFor(delayMinutes, sendWindow) {
  const dt = new Date(Date.now() + (delayMinutes || 0) * 60_000);
  if (!sendWindow?.from || !sendWindow?.to) return dt;

  const [fromH, fromM] = sendWindow.from.split(':').map(Number);
  const [toH, toM] = sendWindow.to.split(':').map(Number);
  const curMins = dt.getUTCHours() * 60 + dt.getUTCMinutes();
  const fromMins = fromH * 60 + fromM;
  const toMins = toH * 60 + toM;

  if (curMins < fromMins) {
    dt.setUTCHours(fromH, fromM, 0, 0);
  } else if (curMins >= toMins) {
    dt.setUTCDate(dt.getUTCDate() + 1);
    dt.setUTCHours(fromH, fromM, 0, 0);
  }
  return dt;
}

// ==================== EVENT CONSUMER ====================

async function resolveRecipientsForRule(hotelId, rule, payload) {
  if (rule.audience === 'guest') {
    const guestId = payload?.guest_id ?? null;
    if (!guestId) return [];
    const { rows } = await query(
      `SELECT id, first_name, last_name, email, phone_e164, phone, language FROM guests WHERE id = $1`,
      [guestId]
    );
    const g = rows[0];
    if (!g) return [];
    const toAddress = rule.channel === 'email' ? g.email : (g.phone_e164 || g.phone);
    return [{
      recipientType: 'guest',
      recipientId: g.id,
      toAddress: toAddress || null,
      language: g.language || 'en',
      guestName: [g.first_name, g.last_name].filter(Boolean).join(' ') || 'Guest',
    }];
  }

  if (rule.audience === 'staff_user' && rule.audience_ref) {
    const { rows } = await query(
      `SELECT id, email, name FROM users WHERE id = $1 AND deleted_at IS NULL AND is_active = TRUE`,
      [rule.audience_ref]
    );
    return rows.map((u) => ({
      recipientType: 'user',
      recipientId: u.id,
      toAddress: rule.channel === 'in_app' ? u.id : u.email,
      language: 'en',
      guestName: u.name,
    }));
  }

  if (rule.audience === 'staff_role' && rule.audience_ref) {
    const { rows } = await query(
      `SELECT DISTINCT u.id, u.email, u.name
       FROM user_roles ur
       JOIN users u ON u.id = ur.user_id
       WHERE ur.role_id = $1::uuid
         AND (ur.hotel_id = $2 OR ur.hotel_id IS NULL)
         AND u.deleted_at IS NULL AND u.is_active = TRUE`,
      [rule.audience_ref, hotelId]
    );
    return rows.map((u) => ({
      recipientType: 'user',
      recipientId: u.id,
      toAddress: rule.channel === 'in_app' ? u.id : u.email,
      language: 'en',
      guestName: u.name,
    }));
  }

  return [];
}

/**
 * Outbox consumer: turns domain events into deduped rows in `notifications`.
 * Never throws in a way that blocks or rolls back business actions.
 */
export async function handleNotificationEvent(event) {
  const hotelId = event.hotel_id ?? null;
  const eventKey = event.event_type;
  const payload = event.payload || {};

  const { rows: rules } = await query(
    `SELECT id, hotel_id, event_key, channel, audience, audience_ref,
            category, delay_minutes, send_window
     FROM notification_rules
     WHERE event_key = $1 AND is_enabled = TRUE
       AND (hotel_id = $2 OR hotel_id IS NULL)
     ORDER BY hotel_id NULLS LAST`,
    [eventKey, hotelId]
  );

  if (rules.length === 0) return { queued: 0, skipped: 0 };

  let hotelName = '';
  if (hotelId) {
    const { rows: hRows } = await query(`SELECT name FROM hotels WHERE id = $1`, [hotelId]);
    hotelName = hRows[0]?.name ?? '';
  }

  let queued = 0;
  let skipped = 0;
  const eventRef = payload.dedupe_ref ?? event.id ?? crypto.randomUUID();

  for (const rule of rules) {
    const recipients = await resolveRecipientsForRule(hotelId, rule, payload);
    for (const rec of recipients) {
      const dedupeKey = `${eventKey}:${eventRef}:${rule.channel}:${rec.recipientType}:${rec.recipientId ?? rec.toAddress}`;
      let status = 'queued';
      let skipReason = null;

      if (rule.channel !== 'in_app' && !rec.toAddress) {
        status = 'skipped';
        skipReason = 'missing_address';
      } else if (rule.category === 'marketing' && rec.recipientType === 'guest') {
        const ok = await hasMarketingConsent(rec.recipientId, rule.channel);
        if (!ok) {
          status = 'skipped';
          skipReason = 'no_marketing_consent';
        }
      }

      if (status === 'queued' && rule.channel !== 'in_app' && rec.toAddress) {
        const suppressed = await isSuppressed(rule.channel, rec.toAddress);
        if (suppressed) {
          status = 'skipped';
          skipReason = 'suppressed';
        }
      }

      const tpl = await resolveTemplate(hotelId, eventKey, rule.channel, rec.language);
      let renderedSubject = null;
      let renderedBody = null;
      let templateId = null;

      if (tpl && status === 'queued') {
        templateId = tpl.id;
        const unsubToken = rule.channel === 'email' && rec.toAddress
          ? signUnsubscribeToken({ guestId: rec.recipientType === 'guest' ? rec.recipientId : null, channel: rule.channel, address: rec.toAddress })
          : '';
        const vars = {
          ...payload,
          hotel_name: payload.hotel_name ?? hotelName,
          guest_name: payload.guest_name ?? rec.guestName,
          unsubscribe_url: unsubToken ? `/unsubscribe/${unsubToken}` : '',
        };
        try {
          const escape = rule.channel === 'email';
          renderedSubject = renderTemplate(tpl.subject, vars, { allowedVariables: tpl.variables, escape });
          renderedBody = renderTemplate(tpl.body, vars, { allowedVariables: tpl.variables, escape });
        } catch (err) {
          status = 'skipped';
          skipReason = `template_render_error: ${err.message}`.slice(0, 200);
        }
      } else if (!tpl && status === 'queued') {
        status = 'skipped';
        skipReason = 'missing_template';
      }

      const scheduledFor = computeScheduledFor(rule.delay_minutes, rule.send_window);
      const { rowCount } = await query(
        `INSERT INTO notifications (
           hotel_id, event_key, channel, category, recipient_type, recipient_id,
           to_address, template_id, payload, rendered_subject, rendered_body,
           status, skip_reason, scheduled_for, dedupe_key
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14::timestamptz,$15)
         ON CONFLICT (dedupe_key) DO NOTHING`,
        [
          hotelId,
          eventKey,
          rule.channel,
          rule.category,
          rec.recipientType,
          rec.recipientId,
          rec.toAddress,
          templateId,
          JSON.stringify({}),
          renderedSubject,
          renderedBody,
          status,
          skipReason,
          scheduledFor.toISOString(),
          dedupeKey,
        ]
      );
      if (rowCount > 0) {
        if (status === 'queued') queued += 1;
        else skipped += 1;
      }
    }
  }

  return { queued, skipped };
}

// ==================== QUEUE WORKER (FOR UPDATE SKIP LOCKED) ====================

export async function processQueuedNotifications(limit = 50, maxAttempts = 3) {
  let claimed = [];
  await tx(async (client) => {
    const { rows } = await client.query(
      `SELECT ${NOTIFICATION_COLUMNS}
       FROM notifications
       WHERE status = 'queued' AND scheduled_for <= NOW()
       ORDER BY scheduled_for ASC, created_at ASC
       LIMIT $1
       FOR UPDATE SKIP LOCKED`,
      [limit]
    );
    if (rows.length > 0) {
      const ids = rows.map((r) => r.id);
      await client.query(
        `UPDATE notifications SET status = 'sending', attempts = attempts + 1 WHERE id = ANY($1::uuid[])`,
        [ids]
      );
      claimed = rows.map((r) => ({ ...r, attempts: r.attempts + 1 }));
    }
  });

  let sent = 0;
  let failed = 0;

  for (const n of claimed) {
    try {
      const adapter = getNotificationAdapter(n.channel);
      const config = await getActiveProviderConfig(n.hotel_id, n.channel);
      const res = await adapter.send({
        notification: n,
        to: n.to_address,
        userId: n.recipient_type === 'user' ? n.recipient_id : null,
        title: n.rendered_subject,
        subject: n.rendered_subject,
        body: n.rendered_body,
        severity: n.category === 'alert' ? 'warning' : 'info',
        config,
      });

      const finalStatus = n.channel === 'in_app' ? 'delivered' : 'sent';
      await query(
        `UPDATE notifications
         SET status = $2, provider = $3, provider_ref = $4,
             sent_at = NOW(), delivered_at = CASE WHEN $2 = 'delivered' THEN NOW() ELSE NULL END,
             last_error = NULL
         WHERE id = $1`,
        [n.id, finalStatus, res.provider, res.providerRef]
      );
      sent += 1;
    } catch (err) {
      const exhausted = n.attempts >= maxAttempts;
      const backoffSeconds = Math.min(3600, n.attempts * 60);
      await query(
        `UPDATE notifications
         SET status = $2,
             last_error = $3,
             scheduled_for = CASE WHEN $2 = 'queued' THEN NOW() + make_interval(secs => $4) ELSE scheduled_for END
         WHERE id = $1`,
        [n.id, exhausted ? 'failed' : 'queued', (err?.message || 'Send error').slice(0, 500), backoffSeconds]
      );
      failed += 1;
    }
  }

  return { claimed: claimed.length, sent, failed };
}

// ==================== NOTIFICATION LOG, RESEND, WEBHOOK, UNSUBSCRIBE ====================

export async function listNotifications(hotelId, { status, event } = {}) {
  const conditions = ['hotel_id = $1'];
  const params = [hotelId];
  if (status) {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }
  if (event) {
    params.push(event);
    conditions.push(`event_key = $${params.length}`);
  }
  const { rows } = await query(
    `SELECT ${NOTIFICATION_COLUMNS} FROM notifications
     WHERE ${conditions.join(' AND ')}
     ORDER BY created_at DESC LIMIT 200`,
    params
  );
  return rows;
}

export async function resendNotification(hotelId, id, actor) {
  const { rows } = await query(
    `SELECT ${NOTIFICATION_COLUMNS} FROM notifications WHERE id = $1 AND hotel_id = $2`,
    [id, hotelId]
  );
  const orig = rows[0];
  if (!orig) throw new AppError(404, 'Notification not found');

  const { rows: created } = await query(
    `INSERT INTO notifications (
       hotel_id, event_key, channel, category, recipient_type, recipient_id,
       to_address, template_id, rendered_subject, rendered_body,
       status, scheduled_for, dedupe_key
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'queued',NOW(),$11)
     RETURNING ${NOTIFICATION_COLUMNS}`,
    [
      orig.hotel_id,
      orig.event_key,
      orig.channel,
      orig.category,
      orig.recipient_type,
      orig.recipient_id,
      orig.to_address,
      orig.template_id,
      orig.rendered_subject,
      orig.rendered_body,
      `resend:${orig.id}:${crypto.randomUUID()}`,
    ]
  );
  await writeAuditLog({
    actorId: actor.id,
    action: 'notification.resend',
    entity: 'notification',
    entityId: created[0].id,
    hotelId,
    meta: { original_id: orig.id },
  });
  return created[0];
}

export async function processNotificationWebhook(provider, rawBody, signature, payload) {
  if (!verifyNotificationWebhook(rawBody, signature)) {
    throw new AppError(401, 'Invalid webhook signature');
  }

  const { rows } = await query(
    `SELECT id, channel, to_address FROM notifications
     WHERE provider = $1 AND provider_ref = $2
     LIMIT 1`,
    [provider, payload.provider_ref]
  );
  const notif = rows[0];
  if (!notif) return { matched: false };

  if (payload.event === 'delivered') {
    await query(
      `UPDATE notifications SET status = 'delivered', delivered_at = NOW() WHERE id = $1`,
      [notif.id]
    );
  } else {
    await query(
      `UPDATE notifications SET status = 'failed', last_error = $2 WHERE id = $1`,
      [notif.id, payload.error ?? payload.event]
    );
    if ((payload.event === 'bounce' || payload.event === 'complaint') && notif.to_address) {
      await query(
        `INSERT INTO suppression_list (channel, address, reason)
         VALUES ($1, lower($2), $3)
         ON CONFLICT (channel, address) DO NOTHING`,
        [notif.channel, notif.to_address, payload.event]
      );
    }
  }
  return { matched: true, notification_id: notif.id, event: payload.event };
}

export async function processUnsubscribe(token) {
  const parsed = verifyUnsubscribeToken(token);
  if (!parsed) throw new AppError(400, 'Invalid or expired unsubscribe token');

  await query(
    `INSERT INTO suppression_list (channel, address, reason)
     VALUES ($1, lower($2), 'unsubscribed')
     ON CONFLICT (channel, address) DO UPDATE SET reason = 'unsubscribed'`,
    [parsed.channel, parsed.address]
  );

  const consentType = CONSENT_TYPE_BY_CHANNEL[parsed.channel];
  if (parsed.guest_id && consentType) {
    await query(
      `INSERT INTO guest_consents (guest_id, consent_type, granted, source)
       VALUES ($1, $2, FALSE, 'unsubscribe_link')`,
      [parsed.guest_id, consentType]
    );
  }
  return { unsubscribed: true, channel: parsed.channel };
}

// ==================== IN-APP NOTIFICATIONS & DEVICES ====================

export async function listMyInAppNotifications(userId) {
  const { rows } = await query(
    `SELECT id, user_id, hotel_id, title, body, link, severity, read_at, created_at
     FROM in_app_notifications
     WHERE user_id = $1
     ORDER BY created_at DESC
     LIMIT 100`,
    [userId]
  );
  return rows;
}

export async function markInAppRead(userId, id) {
  const { rows } = await query(
    `UPDATE in_app_notifications SET read_at = COALESCE(read_at, NOW())
     WHERE id = $1 AND user_id = $2
     RETURNING id, read_at`,
    [id, userId]
  );
  if (rows.length === 0) throw new AppError(404, 'In-app notification not found');
  return rows[0];
}

export async function markAllInAppRead(userId) {
  const { rowCount } = await query(
    `UPDATE in_app_notifications SET read_at = NOW()
     WHERE user_id = $1 AND read_at IS NULL`,
    [userId]
  );
  return { marked_read: rowCount };
}

export async function registerDeviceToken(userId, { platform, token }) {
  const { rows } = await query(
    `INSERT INTO device_tokens (user_id, platform, token, last_seen_at)
     VALUES ($1, $2, $3, NOW())
     ON CONFLICT (token) DO UPDATE SET user_id = EXCLUDED.user_id, platform = EXCLUDED.platform, last_seen_at = NOW()
     RETURNING id, user_id, platform, last_seen_at`,
    [userId, platform, token]
  );
  return rows[0];
}
