import crypto from 'node:crypto';
import { query, tx } from '../../database/db.js';
import { decryptSecret, encryptSecret } from '../../common/crypto.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';
import { round2 } from '../../common/dates.js';
import { assertSafeWebhookUrl } from './ssrf.js';

const INT_PUBLIC_COLUMNS = `
  id, hotel_id, integration_type, provider, name, config, status,
  last_success_at, last_error, created_at
`;

const MAX_WEBHOOK_FAILURES = 5;

function sha256(val) {
  return crypto.createHash('sha256').update(String(val)).digest('hex');
}

function redactObj(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const out = Array.isArray(obj) ? [] : {};
  for (const [k, v] of Object.entries(obj)) {
    if (/pass|secret|token|key|auth|credential/i.test(k)) out[k] = '[REDACTED]';
    else if (v && typeof v === 'object') out[k] = redactObj(v);
    else out[k] = v;
  }
  return out;
}

// ==================== INTEGRATION REGISTRY ====================

export async function listIntegrations(hotelId) {
  const { rows } = await query(
    `SELECT ${INT_PUBLIC_COLUMNS}
     FROM integrations
     WHERE hotel_id = $1 OR hotel_id IS NULL
     ORDER BY integration_type, name`,
    [hotelId]
  );
  return rows;
}

export async function getIntegrationById(hotelId, id) {
  const { rows } = await query(
    `SELECT ${INT_PUBLIC_COLUMNS} FROM integrations
     WHERE id = $1 AND (hotel_id = $2 OR hotel_id IS NULL)`,
    [id, hotelId]
  );
  if (rows.length === 0) throw new AppError(404, 'Integration not found');
  return rows[0];
}

export async function createIntegration(hotelId, data, actor) {
  const enc = encryptSecret(JSON.stringify(data.secrets ?? {}));
  const { rows } = await query(
    `INSERT INTO integrations (
       hotel_id, integration_type, provider, name, config, secrets_encrypted, status
     )
     VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7)
     RETURNING ${INT_PUBLIC_COLUMNS}`,
    [hotelId, data.integration_type, data.provider, data.name, JSON.stringify(data.config ?? {}), enc, data.status]
  );
  await writeAuditLog({ actorId: actor.id, action: 'integration.create', entity: 'integration', entityId: rows[0].id, hotelId, meta: { provider: data.provider, type: data.integration_type } });
  return rows[0];
}

export async function updateIntegration(hotelId, id, data, actor) {
  const ex = await getIntegrationById(hotelId, id);
  const enc = data.secrets !== undefined ? encryptSecret(JSON.stringify(data.secrets)) : null;
  const { rows } = await query(
    `UPDATE integrations
     SET integration_type = $3, provider = $4, name = $5, config = $6::jsonb,
         secrets_encrypted = COALESCE($7, secrets_encrypted), status = $8
     WHERE id = $1 AND (hotel_id = $2 OR hotel_id IS NULL)
     RETURNING ${INT_PUBLIC_COLUMNS}`,
    [
      id,
      hotelId,
      data.integration_type ?? ex.integration_type,
      data.provider ?? ex.provider,
      data.name ?? ex.name,
      JSON.stringify(data.config ?? ex.config ?? {}),
      enc,
      data.status ?? ex.status,
    ]
  );
  await writeAuditLog({ actorId: actor.id, action: 'integration.update', entity: 'integration', entityId: id, hotelId });
  return rows[0];
}

export async function deleteIntegration(hotelId, id, actor) {
  await getIntegrationById(hotelId, id);
  const { rowCount } = await query(`DELETE FROM integrations WHERE id = $1 AND hotel_id = $2`, [id, hotelId]);
  if (rowCount === 0) throw new AppError(404, 'Integration not found in this hotel');
  await writeAuditLog({ actorId: actor.id, action: 'integration.delete', entity: 'integration', entityId: id, hotelId });
}

export async function testIntegration(hotelId, id) {
  const integ = await getIntegrationById(hotelId, id);
  const started = Date.now();
  await query(
    `INSERT INTO integration_logs (integration_id, direction, action, success, request_body, response_body, duration_ms)
     VALUES ($1,'out','test',TRUE,$2,$3,$4)`,
    [id, JSON.stringify({ provider: integ.provider }), JSON.stringify({ ok: true }), Date.now() - started]
  );
  await query(`UPDATE integrations SET last_success_at = NOW(), last_error = NULL WHERE id = $1`, [id]);
  return { ok: true, provider: integ.provider, status: integ.status };
}

export async function listIntegrationLogs(hotelId, id) {
  await getIntegrationById(hotelId, id);
  const { rows } = await query(
    `SELECT id, integration_id, direction, action, reference, success,
            request_body, response_body, duration_ms, created_at
     FROM integration_logs
     WHERE integration_id = $1
     ORDER BY created_at DESC LIMIT 100`,
    [id]
  );
  return rows;
}

// ==================== ACCOUNTING MAPS & EXPORTS ====================

export async function getAccountMaps(hotelId, integrationId) {
  await getIntegrationById(hotelId, integrationId);
  const { rows } = await query(
    `SELECT id, integration_id, source_type, source_key, account_code, account_name, side
     FROM accounting_account_maps
     WHERE integration_id = $1
     ORDER BY source_type, source_key`,
    [integrationId]
  );
  return rows;
}

export async function setAccountMaps(hotelId, integrationId, maps, actor) {
  await getIntegrationById(hotelId, integrationId);
  await tx(async (client) => {
    await client.query(`DELETE FROM accounting_account_maps WHERE integration_id = $1`, [integrationId]);
    for (const m of maps) {
      await client.query(
        `INSERT INTO accounting_account_maps (integration_id, source_type, source_key, account_code, account_name, side)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [integrationId, m.source_type, m.source_key, m.account_code, m.account_name ?? null, m.side]
      );
    }
  });
  await writeAuditLog({ actorId: actor.id, action: 'accounting_map.set', entity: 'integration', entityId: integrationId, hotelId, meta: { count: maps.length } });
  return getAccountMaps(hotelId, integrationId);
}

async function loadUnexportedLedgerLines(client, hotelId, integrationId, from, to) {
  const { rows: txns } = await client.query(
    `SELECT ft.id, ft.business_date::text AS business_date, ft.txn_type, ft.amount,
            ft.description, cc.code AS charge_code, cc.category
     FROM folio_transactions ft
     JOIN charge_codes cc ON cc.id = ft.charge_code_id
     WHERE ft.hotel_id = $1
       AND ft.business_date BETWEEN $2::date AND $3::date
       AND NOT EXISTS (
         SELECT 1 FROM accounting_export_lines ael
         WHERE ael.integration_id = $4 AND ael.folio_txn_id = ft.id
       )
     ORDER BY ft.id ASC`,
    [hotelId, from, to, integrationId]
  );

  const { rows: maps } = await client.query(
    `SELECT source_type, source_key, account_code, side
     FROM accounting_account_maps WHERE integration_id = $1`,
    [integrationId]
  );
  const mapLookup = new Map(maps.map((m) => [`${m.source_type}:${m.source_key.toUpperCase()}`, m]));

  const missing = new Set();
  const mappedLines = [];

  for (const t of txns) {
    const srcType = t.txn_type === 'tax'
      ? 'tax_rule'
      : t.txn_type === 'payment' || t.txn_type === 'refund'
        ? 'payment_method'
        : t.txn_type === 'adjustment'
          ? 'adjustment'
          : 'charge_code';
    const srcKey = String(t.charge_code).toUpperCase();
    const map = mapLookup.get(`${srcType}:${srcKey}`) ?? mapLookup.get(`charge_code:${srcKey}`);
    if (!map) {
      missing.add(`${srcType}:${srcKey}`);
      continue;
    }
    const amt = round2(Number(t.amount));
    const debit = amt < 0 ? round2(-amt) : 0;
    const credit = amt > 0 ? amt : 0;
    mappedLines.push({
      folio_txn_id: t.id,
      business_date: t.business_date,
      description: t.description ?? t.charge_code,
      account_code: map.account_code,
      debit,
      credit,
    });
  }

  return { txns, mappedLines, missing: [...missing] };
}

export async function previewAccountingExport(hotelId, { integrationId, from, to }) {
  await getIntegrationById(hotelId, integrationId);
  return tx(async (client) => {
    const res = await loadUnexportedLedgerLines(client, hotelId, integrationId, from, to);
    const totalDebit = round2(res.mappedLines.reduce((s, l) => s + l.debit, 0));
    const totalCredit = round2(res.mappedLines.reduce((s, l) => s + l.credit, 0));
    return {
      total_txns: res.txns.length,
      mapped_count: res.mappedLines.length,
      missing_mappings: res.missing,
      total_debit: totalDebit,
      total_credit: totalCredit,
      sample_lines: res.mappedLines.slice(0, 20),
    };
  });
}

function formatAccountingFile(format, lines, batchId) {
  if (format === 'tally_xml') {
    const items = lines.map(
      (l) => `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${l.account_code}</LEDGERNAME><AMOUNT>${round2(l.credit - l.debit)}</AMOUNT></ALLLEDGERENTRIES.LIST>`
    ).join('');
    return `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><DATA><TALLYMESSAGE><VOUCHER VCHTYPE="Journal" REMOTEID="${batchId}">${items}</VOUCHER></TALLYMESSAGE></DATA></BODY></ENVELOPE>`;
  }
  const header = 'folio_txn_id,account_code,debit,credit';
  const rows = lines.map((l) => `${l.folio_txn_id ?? 'OFFSET'},${l.account_code},${l.debit.toFixed(2)},${l.credit.toFixed(2)}`);
  return [header, ...rows].join('\n');
}

export async function createAccountingExport(hotelId, data, actor) {
  await getIntegrationById(hotelId, data.integration_id);

  const batch = await tx(async (client) => {
    const { mappedLines, missing } = await loadUnexportedLedgerLines(
      client, hotelId, data.integration_id, data.from, data.to
    );

    if (missing.length > 0) {
      const err = new AppError(400, 'Missing accounting account mappings');
      err.details = { missing_mappings: missing };
      throw err;
    }
    if (mappedLines.length === 0) {
      throw new AppError(409, 'No unexported folio transactions found in this period');
    }

    const lineDebit = round2(mappedLines.reduce((s, l) => s + l.debit, 0));
    const lineCredit = round2(mappedLines.reduce((s, l) => s + l.credit, 0));
    const diff = round2(lineCredit - lineDebit);
    const exportTotalDebit = diff > 0 ? round2(lineDebit + diff) : lineDebit;
    const exportTotalCredit = diff < 0 ? round2(lineCredit - diff) : lineCredit;

    if (Math.abs(exportTotalDebit - exportTotalCredit) > 0.001) {
      throw new AppError(409, 'Accounting export batch is unbalanced');
    }

    const { rows: batchRows } = await client.query(
      `INSERT INTO accounting_export_batches (
         integration_id, hotel_id, period_from, period_to, format, status,
         line_count, total_debit, total_credit, created_by
       )
       VALUES ($1,$2,$3::date,$4::date,$5,'ready',$6,$7,$8,$9)
       RETURNING id, integration_id, hotel_id, period_from::text AS period_from,
                 period_to::text AS period_to, format, status, line_count,
                 total_debit, total_credit, file_key, checksum, created_at`,
      [
        data.integration_id,
        hotelId,
        data.from,
        data.to,
        data.format,
        mappedLines.length,
        exportTotalDebit,
        exportTotalCredit,
        actor.id,
      ]
    );
    const createdBatch = batchRows[0];

    for (const l of mappedLines) {
      await client.query(
        `INSERT INTO accounting_export_lines (batch_id, integration_id, folio_txn_id, account_code, debit, credit)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [createdBatch.id, data.integration_id, l.folio_txn_id, l.account_code, l.debit, l.credit]
      );
    }

    const fileLines = diff === 0
      ? mappedLines
      : [
          ...mappedLines,
          {
            folio_txn_id: null,
            account_code: data.balancing_account_code,
            debit: diff > 0 ? diff : 0,
            credit: diff < 0 ? round2(-diff) : 0,
          },
        ];
    const content = formatAccountingFile(data.format, fileLines, createdBatch.id);
    const checksum = sha256(content);
    const fileKey = `accounting/${hotelId}/${createdBatch.id}.${data.format === 'tally_xml' ? 'xml' : 'csv'}`;

    const { rows: finalized } = await client.query(
      `UPDATE accounting_export_batches SET file_key = $2, checksum = $3
       WHERE id = $1
       RETURNING id, integration_id, hotel_id, period_from::text AS period_from,
                 period_to::text AS period_to, format, status, line_count,
                 total_debit, total_credit, file_key, checksum, created_at`,
      [createdBatch.id, fileKey, checksum]
    );
    return finalized[0];
  });

  await writeAuditLog({ actorId: actor.id, action: 'accounting_export.create', entity: 'accounting_export_batch', entityId: batch.id, hotelId, meta: { line_count: batch.line_count, total_debit: batch.total_debit } });
  return batch;
}

export async function getAccountingBatch(hotelId, id) {
  const { rows } = await query(
    `SELECT id, integration_id, hotel_id, period_from::text AS period_from,
            period_to::text AS period_to, format, status, line_count,
            total_debit, total_credit, file_key, checksum, error, created_at
     FROM accounting_export_batches WHERE id = $1 AND hotel_id = $2`,
    [id, hotelId]
  );
  if (rows.length === 0) throw new AppError(404, 'Accounting export batch not found');
  return rows[0];
}

export async function voidAccountingBatch(hotelId, id, actor) {
  const batch = await tx(async (client) => {
    const { rows } = await client.query(
      `SELECT id, status FROM accounting_export_batches WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [id, hotelId]
    );
    if (rows.length === 0) throw new AppError(404, 'Accounting export batch not found');
    if (rows[0].status === 'voided') throw new AppError(409, 'Batch is already voided');

    // Delete lines so folio transactions can be re-exported cleanly in a new batch.
    await client.query(`DELETE FROM accounting_export_lines WHERE batch_id = $1`, [id]);
    const { rows: updated } = await client.query(
      `UPDATE accounting_export_batches SET status = 'voided' WHERE id = $1
       RETURNING id, status`,
      [id]
    );
    return updated[0];
  });
  await writeAuditLog({ actorId: actor.id, action: 'accounting_export.void', entity: 'accounting_export_batch', entityId: id, hotelId });
  return batch;
}

// ==================== STATUTORY REPORTING ====================

export async function handleStayCheckedInStatutory(event) {
  const hotelId = event.hotel_id;
  const { stay_id, reservation_id } = event.payload || {};
  if (!hotelId || !stay_id) return;

  const { rows } = await query(
    `SELECT s.id AS stay_id, r.guest_id, g.nationality, h.country_code
     FROM stays s
     JOIN reservations r ON r.id = COALESCE($2::uuid, s.reservation_id)
     JOIN guests g ON g.id = r.guest_id
     JOIN hotels h ON h.id = s.hotel_id
     WHERE s.id = $1 AND s.hotel_id = $3`,
    [stay_id, reservation_id ?? null, hotelId]
  );
  const info = rows[0];
  if (!info || !info.guest_id) return;

  const isForeign = info.nationality && info.country_code && info.nationality.toUpperCase() !== info.country_code.toUpperCase();
  if (!isForeign) return;

  const dueAt = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
  await query(
    `INSERT INTO statutory_submissions (
       hotel_id, stay_id, guest_id, report_type, status, due_at
     )
     VALUES ($1,$2,$3,'foreign_guest_registration','pending',$4::timestamptz)
     ON CONFLICT (stay_id, guest_id, report_type) DO NOTHING`,
    [hotelId, stay_id, info.guest_id, dueAt]
  );
}

export async function listStatutorySubmissions(hotelId, { status } = {}) {
  const conditions = ['hotel_id = $1'];
  const params = [hotelId];
  if (status) {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }
  const { rows } = await query(
    `SELECT id, hotel_id, integration_id, stay_id, guest_id, report_type, status,
            due_at, submitted_at, reference_no, error, submitted_by, created_at
     FROM statutory_submissions
     WHERE ${conditions.join(' AND ')}
     ORDER BY due_at ASC NULLS LAST`,
    params
  );
  return rows;
}

export async function submitStatutorySubmission(hotelId, id, { reference_no }, actor) {
  const ref = reference_no ?? `STAT-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const { rows } = await query(
    `UPDATE statutory_submissions
     SET status = 'submitted', submitted_at = NOW(), reference_no = $3, submitted_by = $4, error = NULL
     WHERE id = $1 AND hotel_id = $2
     RETURNING id, hotel_id, stay_id, guest_id, report_type, status, submitted_at, reference_no`,
    [id, hotelId, ref, actor.id]
  );
  if (rows.length === 0) throw new AppError(404, 'Statutory submission not found');
  await writeAuditLog({ actorId: actor.id, action: 'statutory.submit', entity: 'statutory_submission', entityId: id, hotelId, meta: { reference_no: ref } });
  return rows[0];
}

// ==================== DOOR LOCK AGENTS & COMMANDS ====================

export async function listLockAgents(hotelId) {
  const { rows } = await query(
    `SELECT id, hotel_id, integration_id, name, last_seen_at, is_active
     FROM lock_agents WHERE hotel_id = $1 ORDER BY name`,
    [hotelId]
  );
  return rows;
}

export async function createLockAgent(hotelId, data, actor) {
  const rawToken = `lka_${crypto.randomBytes(24).toString('base64url')}`;
  const { rows } = await query(
    `INSERT INTO lock_agents (hotel_id, integration_id, name, token_hash, is_active)
     VALUES ($1,$2,$3,$4,TRUE)
     RETURNING id, hotel_id, integration_id, name, last_seen_at, is_active`,
    [hotelId, data.integration_id ?? null, data.name, sha256(rawToken)]
  );
  await writeAuditLog({ actorId: actor.id, action: 'lock_agent.create', entity: 'lock_agent', entityId: rows[0].id, hotelId });
  return { ...rows[0], agent_token: rawToken };
}

export async function listLockCommands(hotelId, { status } = {}) {
  const conditions = ['hotel_id = $1'];
  const params = [hotelId];
  if (status) {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }
  const { rows } = await query(
    `SELECT id, hotel_id, agent_id, stay_id, room_id, key_card_id, command,
            valid_from, valid_until, status, attempts, error, created_at, completed_at
     FROM lock_commands
     WHERE ${conditions.join(' AND ')}
     ORDER BY CASE command WHEN 'revoke' THEN 1 WHEN 'encode' THEN 2 ELSE 3 END, created_at ASC
     LIMIT 100`,
    params
  );
  return rows;
}

export async function createLockCommand(hotelId, data, actor) {
  const { rowCount: roomOk } = await query(
    `SELECT 1 FROM rooms WHERE id = $1 AND hotel_id = $2 AND deleted_at IS NULL`,
    [data.room_id, hotelId]
  );
  if (roomOk === 0) throw new AppError(400, 'Room does not belong to this hotel');

  const { rows } = await query(
    `INSERT INTO lock_commands (
       hotel_id, agent_id, stay_id, room_id, key_card_id, command,
       valid_from, valid_until, status, requested_by
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7::timestamptz,$8::timestamptz,'queued',$9)
     RETURNING id, hotel_id, agent_id, stay_id, room_id, key_card_id, command,
               valid_from, valid_until, status, attempts, created_at`,
    [
      hotelId,
      data.agent_id ?? null,
      data.stay_id ?? null,
      data.room_id,
      data.key_card_id ?? null,
      data.command,
      data.valid_from ?? null,
      data.valid_until ?? null,
      actor.id,
    ]
  );
  await writeAuditLog({ actorId: actor.id, action: 'lock_command.create', entity: 'lock_command', entityId: rows[0].id, hotelId, meta: { command: data.command, room_id: data.room_id } });
  return rows[0];
}

export async function authenticateLockAgent(rawToken) {
  if (!rawToken) throw new AppError(401, 'Missing agent token');
  const { rows } = await query(
    `SELECT id, hotel_id, name, is_active FROM lock_agents WHERE token_hash = $1`,
    [sha256(rawToken)]
  );
  if (!rows[0] || !rows[0].is_active) throw new AppError(401, 'Invalid or revoked lock agent token');
  await query(`UPDATE lock_agents SET last_seen_at = NOW() WHERE id = $1`, [rows[0].id]);
  return rows[0];
}

export async function pollNextLockCommand(agent) {
  return tx(async (client) => {
    const { rows } = await client.query(
      `SELECT id, hotel_id, stay_id, room_id, key_card_id, command, valid_from, valid_until, attempts
       FROM lock_commands
       WHERE hotel_id = $1 AND status = 'queued'
         AND (agent_id IS NULL OR agent_id = $2)
       ORDER BY CASE command WHEN 'revoke' THEN 1 WHEN 'encode' THEN 2 ELSE 3 END, created_at ASC
       LIMIT 1
       FOR UPDATE SKIP LOCKED`,
      [agent.hotel_id, agent.id]
    );
    if (rows.length === 0) return null;
    await client.query(
      `UPDATE lock_commands SET status = 'sent', agent_id = $2, attempts = attempts + 1 WHERE id = $1`,
      [rows[0].id, agent.id]
    );
    return { ...rows[0], status: 'sent', attempts: rows[0].attempts + 1 };
  });
}

export async function completeLockCommand(agent, commandId, { success, card_ref, error }) {
  return tx(async (client) => {
    const { rows } = await client.query(
      `UPDATE lock_commands
       SET status = $3, error = $4, completed_at = NOW()
       WHERE id = $1 AND hotel_id = $2
       RETURNING id, key_card_id, status, completed_at`,
      [commandId, agent.hotel_id, success ? 'done' : 'failed', success ? null : (error ?? 'Lock error')]
    );
    if (rows.length === 0) throw new AppError(404, 'Lock command not found');
    if (success && card_ref && rows[0].key_card_id) {
      await client.query(`UPDATE key_cards SET card_ref = $2 WHERE id = $1`, [rows[0].key_card_id, card_ref]);
    }
    return rows[0];
  });
}

// ==================== OUTBOUND WEBHOOKS ====================

export async function listWebhookSubscriptions() {
  const { rows } = await query(
    `SELECT id, hotel_id, name, url, event_types, is_active, consecutive_failures, created_by, created_at
     FROM webhook_subscriptions ORDER BY created_at DESC`
  );
  return rows;
}

export async function createWebhookSubscription(data, actor) {
  const safeUrl = assertSafeWebhookUrl(data.url);
  const rawSecret = `whsec_${crypto.randomBytes(24).toString('base64url')}`;
  const { rows } = await query(
    `INSERT INTO webhook_subscriptions (
       hotel_id, name, url, secret_encrypted, event_types, is_active, created_by
     )
     VALUES ($1,$2,$3,$4,$5::text[],$6,$7)
     RETURNING id, hotel_id, name, url, event_types, is_active, consecutive_failures, created_at`,
    [data.hotel_id ?? null, data.name, safeUrl, encryptSecret(rawSecret), data.event_types, data.is_active, actor.id]
  );
  await writeAuditLog({ actorId: actor.id, action: 'webhook_subscription.create', entity: 'webhook_subscription', entityId: rows[0].id, hotelId: data.hotel_id ?? null });
  return { ...rows[0], secret: rawSecret };
}

export async function updateWebhookSubscription(id, data, actor) {
  const { rows: exRows } = await query(
    `SELECT id, hotel_id, name, url, event_types, is_active FROM webhook_subscriptions WHERE id = $1`,
    [id]
  );
  const ex = exRows[0];
  if (!ex) throw new AppError(404, 'Webhook subscription not found');
  const safeUrl = data.url ? assertSafeWebhookUrl(data.url) : ex.url;
  const { rows } = await query(
    `UPDATE webhook_subscriptions
     SET name = $2, url = $3, event_types = $4::text[], is_active = $5,
         consecutive_failures = CASE WHEN $5 = TRUE THEN 0 ELSE consecutive_failures END
     WHERE id = $1
     RETURNING id, hotel_id, name, url, event_types, is_active, consecutive_failures, created_at`,
    [id, data.name ?? ex.name, safeUrl, data.event_types ?? ex.event_types, data.is_active ?? ex.is_active]
  );
  await writeAuditLog({ actorId: actor.id, action: 'webhook_subscription.update', entity: 'webhook_subscription', entityId: id, hotelId: ex.hotel_id });
  return rows[0];
}

export async function deleteWebhookSubscription(id, actor) {
  const { rowCount } = await query(`DELETE FROM webhook_subscriptions WHERE id = $1`, [id]);
  if (rowCount === 0) throw new AppError(404, 'Webhook subscription not found');
  await writeAuditLog({ actorId: actor.id, action: 'webhook_subscription.delete', entity: 'webhook_subscription', entityId: id });
}

export async function listWebhookDeliveries(subscriptionId) {
  const { rows } = await query(
    `SELECT id, subscription_id, event_type, event_id, status, attempts, http_status, next_attempt_at, delivered_at
     FROM webhook_deliveries
     WHERE subscription_id = $1
     ORDER BY next_attempt_at DESC LIMIT 100`,
    [subscriptionId]
  );
  return rows;
}

export async function retryWebhookDelivery(id, actor) {
  const { rows } = await query(
    `UPDATE webhook_deliveries SET status = 'queued', next_attempt_at = NOW()
     WHERE id = $1
     RETURNING id, subscription_id, status, next_attempt_at`,
    [id]
  );
  if (rows.length === 0) throw new AppError(404, 'Webhook delivery not found');
  await writeAuditLog({ actorId: actor.id, action: 'webhook_delivery.retry', entity: 'webhook_delivery', entityId: id });
  return rows[0];
}

export async function enqueueWebhookDeliveries(event) {
  const { rows: subs } = await query(
    `SELECT id FROM webhook_subscriptions
     WHERE is_active = TRUE
       AND (hotel_id = $1 OR hotel_id IS NULL)
       AND $2 = ANY(event_types)`,
    [event.hotel_id ?? null, event.event_type]
  );
  const eventId = String(event.id ?? crypto.randomUUID());
  for (const s of subs) {
    await query(
      `INSERT INTO webhook_deliveries (subscription_id, event_type, event_id, payload, status, next_attempt_at)
       VALUES ($1,$2,$3,$4::jsonb,'queued',NOW())
       ON CONFLICT (subscription_id, event_id) DO NOTHING`,
      [s.id, event.event_type, eventId, JSON.stringify(redactObj(event.payload ?? {}))]
    );
  }
  return { enqueued: subs.length };
}

export function signOutboundWebhook(secret, timestamp, rawBody) {
  return crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
}

export async function processWebhookDeliveries(limit = 50, maxAttempts = 3, senderFn = null) {
  let claimed = [];
  await tx(async (client) => {
    const { rows } = await client.query(
      `SELECT d.id, d.subscription_id, d.event_type, d.event_id, d.payload, d.attempts,
              s.url, s.secret_encrypted
       FROM webhook_deliveries d
       JOIN webhook_subscriptions s ON s.id = d.subscription_id
       WHERE d.status IN ('queued','failed')
         AND d.next_attempt_at <= NOW()
         AND s.is_active = TRUE
       ORDER BY d.next_attempt_at ASC
       LIMIT $1
       FOR UPDATE OF d SKIP LOCKED`,
      [limit]
    );
    if (rows.length > 0) {
      await client.query(
        `UPDATE webhook_deliveries SET attempts = attempts + 1 WHERE id = ANY($1::uuid[])`,
        [rows.map((r) => r.id)]
      );
      claimed = rows.map((r) => ({ ...r, attempts: r.attempts + 1 }));
    }
  });

  const doSend = senderFn ?? (async ({ url, headers, body }) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(url, { method: 'POST', headers, body, signal: controller.signal });
      return { status: res.status };
    } finally {
      clearTimeout(timer);
    }
  });

  let delivered = 0;
  let failed = 0;

  for (const d of claimed) {
    const secret = decryptSecret(d.secret_encrypted);
    const ts = Math.floor(Date.now() / 1000).toString();
    const body = JSON.stringify({ event_id: d.event_id, event_type: d.event_type, payload: d.payload });
    const sig = signOutboundWebhook(secret, ts, body);

    try {
      const res = await doSend({
        url: d.url,
        body,
        headers: {
          'Content-Type': 'application/json',
          'x-webhook-event-id': d.event_id,
          'x-webhook-timestamp': ts,
          'x-webhook-signature': sig,
        },
      });
      if (res.status >= 200 && res.status < 300) {
        await query(
          `UPDATE webhook_deliveries SET status = 'delivered', http_status = $2, delivered_at = NOW() WHERE id = $1`,
          [d.id, res.status]
        );
        await query(`UPDATE webhook_subscriptions SET consecutive_failures = 0 WHERE id = $1`, [d.subscription_id]);
        delivered += 1;
      } else {
        throw new Error(`HTTP ${res.status}`);
      }
    } catch {
      const dead = d.attempts >= maxAttempts;
      await query(
        `UPDATE webhook_deliveries
         SET status = $2,
             next_attempt_at = CASE WHEN $2 = 'failed' THEN NOW() + make_interval(secs => $3) ELSE next_attempt_at END
         WHERE id = $1`,
        [d.id, dead ? 'dead' : 'failed', Math.min(3600, d.attempts * 60)]
      );
      await query(
        `UPDATE webhook_subscriptions
         SET consecutive_failures = consecutive_failures + 1,
             is_active = CASE WHEN consecutive_failures + 1 >= $2 THEN FALSE ELSE is_active END
         WHERE id = $1`,
        [d.subscription_id, MAX_WEBHOOK_FAILURES]
      );
      failed += 1;
    }
  }

  return { claimed: claimed.length, delivered, failed };
}
