import crypto from 'node:crypto';
import { query, tx } from '../../database/db.js';
import { AppError } from '../../common/errors.js';
import { writeAuditLog } from '../../common/audit.js';
import { loadUserPermissions } from '../../common/permissions.js';
import { assertUuid, mapPgError } from '../../common/crud-helpers.js';

const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');

// ---------- Domain 53: Multi-tenancy ----------
export async function listTenants() {
  const { rows } = await query(`SELECT * FROM tenants ORDER BY created_at DESC`);
  return rows;
}
export async function createTenant(data, actorId) {
  try {
    const { rows } = await query(
      `INSERT INTO tenants (name, slug, region, status) VALUES ($1,$2,$3,'trial') RETURNING *`,
      [data.name, data.slug, data.region ?? null]
    );
    await writeAuditLog({ actorId, action: 'tenant.create', entity: 'tenant', entityId: rows[0].id });
    return rows[0];
  } catch (err) {
    throw mapPgError(err, 'tenant');
  }
}
export async function listPlans() {
  const { rows } = await query(`SELECT * FROM plans ORDER BY name`);
  return rows;
}
export async function createPlan(data, actorId) {
  try {
    const { rows } = await query(
      `INSERT INTO plans (code, name, limits, price_monthly) VALUES ($1,$2,$3::jsonb,$4) RETURNING *`,
      [data.code, data.name, JSON.stringify(data.limits), data.priceMonthly ?? null]
    );
    await writeAuditLog({ actorId, action: 'tenant.plan_create', entity: 'plan', entityId: rows[0].id });
    return rows[0];
  } catch (err) {
    throw mapPgError(err, 'plan');
  }
}

// ---------- Domain 54: Mobile & Offline Sync ----------
export async function listDevices(userId) {
  const { rows } = await query(`SELECT id, user_id, device_label, platform, last_sync_cursor, last_seen_at, revoked_at FROM devices WHERE user_id = $1 ORDER BY last_seen_at DESC NULLS LAST`, [userId]);
  return rows;
}
export async function registerDevice(data, userId) {
  const { rows } = await query(
    `INSERT INTO devices (user_id, device_label, platform, push_token, last_seen_at)
     VALUES ($1,$2,$3,$4,now()) RETURNING id, user_id, device_label, platform, last_sync_cursor, last_seen_at`,
    [userId, data.deviceLabel ?? null, data.platform ?? null, data.pushToken ?? null]
  );
  return rows[0];
}
export async function revokeDevice(id, actorId) {
  assertUuid(id, 'device id');
  const { rows } = await query(`UPDATE devices SET revoked_at = now() WHERE id = $1 RETURNING id, user_id, revoked_at`, [id]);
  if (!rows[0]) throw new AppError(404, 'Device not found');
  await writeAuditLog({ actorId, action: 'device.revoke', entity: 'device', entityId: id });
  return rows[0];
}
export async function getChangesSince(hotelId, sinceId = 0, limit = 200) {
  const { rows } = await query(
    `SELECT * FROM change_log WHERE hotel_id = $1 AND id > $2 ORDER BY id ASC LIMIT $3`,
    [hotelId, Number(sinceId) || 0, Math.min(Number(limit) || 200, 500)]
  );
  const nextCursor = rows.length ? rows[rows.length - 1].id : Number(sinceId) || 0;
  return { changes: rows, nextCursor };
}
export async function recordClientAction(data, userId) {
  const existing = await query(`SELECT * FROM processed_client_actions WHERE client_action_id = $1`, [data.clientActionId]);
  if (existing.rows[0]) return { deduplicated: true, action: existing.rows[0] };
  const { rows } = await query(
    `INSERT INTO processed_client_actions (client_action_id, user_id, result) VALUES ($1,$2,$3::jsonb) RETURNING *`,
    [data.clientActionId, userId, JSON.stringify(data.result ?? {})]
  );
  return { deduplicated: false, action: rows[0] };
}

// ---------- Domain 55: Languages & Currencies ----------
export async function listLanguages() {
  const { rows } = await query(`SELECT * FROM languages ORDER BY code`);
  return rows;
}
export async function upsertTranslation(data, actorId) {
  const { rows } = await query(
    `INSERT INTO translations (entity_type, entity_id, field, language, text, updated_by)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (entity_type, entity_id, field, language) DO UPDATE SET text = EXCLUDED.text, updated_by = EXCLUDED.updated_by
     RETURNING *`,
    [data.entityType, data.entityId, data.field, data.language, data.text, actorId]
  );
  await writeAuditLog({ actorId, action: 'translation.edit', entity: 'translation', entityId: data.entityId, meta: { language: data.language, field: data.field } });
  return rows[0];
}
export async function listCurrencies() {
  const { rows } = await query(`SELECT * FROM currencies ORDER BY code`);
  return rows;
}
export async function upsertCurrency(data, actorId) {
  const { rows } = await query(
    `INSERT INTO currencies (code, name, symbol, decimal_places, is_active)
     VALUES ($1,$2,$3,$4,TRUE)
     ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, symbol = EXCLUDED.symbol, decimal_places = EXCLUDED.decimal_places
     RETURNING *`,
    [data.code, data.name, data.symbol ?? null, data.decimalPlaces]
  );
  await writeAuditLog({ actorId, action: 'currency.edit', entity: 'currency', entityId: data.code });
  return rows[0];
}

// ---------- Domain 56: File & Document Service ----------
export async function createFileMetadata(data, actorId) {
  const storageKey = `${data.hotelId || 'group'}/${data.ownerType}/${crypto.randomUUID()}-${data.originalName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
  const { rows } = await query(
    `INSERT INTO files (hotel_id, owner_type, owner_id, storage_key, original_name, mime_type, size_bytes, sha256, status, classification, retention_until, uploaded_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',$9,$10::date,$11) RETURNING *`,
    [data.hotelId ?? null, data.ownerType, data.ownerId, storageKey, data.originalName, data.mimeType, data.sizeBytes, data.sha256 ?? null, data.classification, data.retentionUntil ?? null, actorId]
  );
  await writeAuditLog({ actorId, hotelId: data.hotelId ?? null, action: 'file.upload_init', entity: 'file', entityId: rows[0].id });
  return rows[0];
}
export async function markFileReady(id, actorId) {
  assertUuid(id, 'file id');
  const { rows } = await query(`UPDATE files SET status = 'ready' WHERE id = $1 AND deleted_at IS NULL RETURNING *`, [id]);
  if (!rows[0]) throw new AppError(404, 'File not found');
  await writeAuditLog({ actorId, hotelId: rows[0].hotel_id, action: 'file.ready', entity: 'file', entityId: id });
  return rows[0];
}
export async function softDeleteFile(id, actorId) {
  assertUuid(id, 'file id');
  const { rows } = await query(`UPDATE files SET status = 'deleted', deleted_at = now() WHERE id = $1 AND deleted_at IS NULL RETURNING *`, [id]);
  if (!rows[0]) throw new AppError(404, 'File not found');
  await writeAuditLog({ actorId, hotelId: rows[0].hotel_id, action: 'file.delete', entity: 'file', entityId: id });
  return rows[0];
}

// ---------- Domain 57: Search ----------
export async function upsertSearchDocument(data) {
  const { rows } = await query(
    `INSERT INTO search_documents (entity_type, entity_id, hotel_id, title, subtitle, keywords, required_permission, tsv, boost, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,to_tsvector('simple', coalesce($4,'') || ' ' || coalesce($5,'') || ' ' || coalesce($6,'')),$8,now())
     ON CONFLICT (entity_type, entity_id) DO UPDATE SET
       hotel_id = EXCLUDED.hotel_id, title = EXCLUDED.title, subtitle = EXCLUDED.subtitle, keywords = EXCLUDED.keywords,
       required_permission = EXCLUDED.required_permission, tsv = EXCLUDED.tsv, boost = EXCLUDED.boost, updated_at = now()
     RETURNING *`,
    [data.entityType, data.entityId, data.hotelId ?? null, data.title, data.subtitle ?? null, data.keywords ?? null, data.requiredPermission, data.boost]
  );
  return rows[0];
}
export async function searchDocuments(q, user, hotelId = null) {
  const term = String(q || '').trim();
  if (!term) return [];
  const { rows } = await query(
    `SELECT entity_type, entity_id, hotel_id, title, subtitle, required_permission, boost
     FROM search_documents
     WHERE ($2::uuid IS NULL OR hotel_id = $2::uuid OR hotel_id IS NULL)
       AND (tsv @@ plainto_tsquery('simple', $1) OR lower(title || ' ' || coalesce(keywords,'')) % lower($1) OR lower(title) LIKE '%' || lower($1) || '%')
     ORDER BY boost DESC, updated_at DESC
     LIMIT 50`,
    [term, hotelId]
  );
  if (user.isSuperAdmin) return rows;
  const perms = await loadUserPermissions(user.id);
  return rows.filter((r) => {
    if (perms.global.has(r.required_permission)) return true;
    return r.hotel_id ? Boolean(perms.byHotel.get(r.hotel_id)?.has(r.required_permission)) : false;
  });
}

// ---------- Domain 58: Observability ----------
export async function recordJobRun(jobName, fn, hotelId = null) {
  const started = await query(
    `INSERT INTO job_runs (job_name, hotel_id, status) VALUES ($1,$2,'running') RETURNING id`,
    [jobName, hotelId]
  );
  const runId = started.rows[0].id;
  try {
    const result = await fn();
    const processed = typeof result?.processed === 'number' ? result.processed : null;
    await query(
      `UPDATE job_runs SET status = 'succeeded', finished_at = now(), processed = $1 WHERE id = $2`,
      [processed, runId]
    );
    return result;
  } catch (err) {
    await query(
      `UPDATE job_runs SET status = 'failed', finished_at = now(), error = $1 WHERE id = $2`,
      [String(err?.message || err).slice(0, 1000), runId]
    );
    throw err;
  }
}
export async function listJobRuns(jobName) {
  const { rows } = jobName
    ? await query(`SELECT * FROM job_runs WHERE job_name = $1 ORDER BY started_at DESC LIMIT 100`, [jobName])
    : await query(`SELECT * FROM job_runs ORDER BY started_at DESC LIMIT 100`);
  return rows;
}
export async function listSystemAlerts() {
  const { rows } = await query(`SELECT * FROM system_alerts ORDER BY last_seen_at DESC LIMIT 100`);
  return rows;
}
export async function acknowledgeSystemAlert(id, actorId) {
  assertUuid(id, 'alert id');
  const { rows } = await query(`UPDATE system_alerts SET acknowledged_by = $1 WHERE id = $2 RETURNING *`, [actorId, id]);
  if (!rows[0]) throw new AppError(404, 'Alert not found');
  return rows[0];
}

// ---------- Domain 60: Public API Clients ----------
export async function listApiClients() {
  const { rows } = await query(`SELECT id, name, client_id, scopes, hotel_ids, rate_limit_per_min, environment, is_active, created_by FROM api_clients ORDER BY name`);
  return rows;
}
export async function createApiClient(data, actorId) {
  const clientId = `hc_${crypto.randomBytes(12).toString('hex')}`;
  const rawSecret = `hs_${crypto.randomBytes(24).toString('hex')}`;
  const { rows } = await query(
    `INSERT INTO api_clients (name, client_id, secret_hash, scopes, hotel_ids, rate_limit_per_min, environment, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     RETURNING id, name, client_id, scopes, hotel_ids, rate_limit_per_min, environment, is_active`,
    [data.name, clientId, sha256(rawSecret), data.scopes, data.hotelIds, data.rateLimitPerMin, data.environment, actorId]
  );
  await writeAuditLog({ actorId, action: 'api_client.create', entity: 'api_client', entityId: rows[0].id, meta: { clientId } });
  // Secret returned only once on creation
  return { ...rows[0], client_secret: rawSecret };
}
export async function revokeApiClient(id, actorId) {
  assertUuid(id, 'API client id');
  const { rows } = await query(`UPDATE api_clients SET is_active = FALSE WHERE id = $1 RETURNING id, name, client_id, is_active`, [id]);
  if (!rows[0]) throw new AppError(404, 'API client not found');
  await writeAuditLog({ actorId, action: 'api_client.revoke', entity: 'api_client', entityId: id });
  return rows[0];
}

// ---------- Domain 61: Data Warehouse & AI ----------
export async function listAiAuditLogs() {
  const { rows } = await query(`SELECT * FROM ai_audit_log ORDER BY created_at DESC LIMIT 200`);
  return rows;
}
export async function createAiAuditLog(data, actorId) {
  const { rows } = await query(
    `INSERT INTO ai_audit_log (feature, user_id, hotel_id, model, input_hash, output_ref, tokens_in, tokens_out)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [data.feature, actorId, data.hotelId ?? null, data.model, data.inputHash ?? null, data.outputRef ?? null, data.tokensIn ?? null, data.tokensOut ?? null]
  );
  return rows[0];
}
export async function listWarehouseSyncState() {
  const { rows } = await query(`SELECT * FROM warehouse_sync_state ORDER BY source`);
  return rows;
}

// ---------- Domain 62: Certifications & Data Residency ----------
export async function listAccessReviews() {
  const { rows } = await query(`SELECT * FROM access_reviews ORDER BY created_at DESC`);
  return rows;
}
export async function createAccessReview(data, actorId) {
  const created = await tx(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO access_reviews (period, hotel_id, status) VALUES ($1,$2,'open') RETURNING *`,
      [data.period, data.hotelId ?? null]
    );
    const review = rows[0];
    const usersRes = await client.query(
      `SELECT u.id, COALESCE(json_agg(json_build_object('role_id', ur.role_id, 'hotel_id', ur.hotel_id)) FILTER (WHERE ur.role_id IS NOT NULL), '[]'::json) AS roles
       FROM users u LEFT JOIN user_roles ur ON ur.user_id = u.id
       WHERE u.deleted_at IS NULL AND u.is_active = TRUE
       GROUP BY u.id`
    );
    for (const u of usersRes.rows) {
      await client.query(
        `INSERT INTO access_review_items (review_id, user_id, role_summary) VALUES ($1,$2,$3::jsonb)`,
        [review.id, u.id, JSON.stringify(u.roles)]
      );
    }
    return { ...review, itemCount: usersRes.rowCount };
  });
  await writeAuditLog({ actorId, hotelId: data.hotelId ?? null, action: 'access_review.create', entity: 'access_review', entityId: created.id });
  return created;
}
export async function decideAccessReviewItem(reviewId, userId, decision, actorId) {
  assertUuid(reviewId, 'review id');
  assertUuid(userId, 'user id');
  const { rows } = await query(
    `UPDATE access_review_items SET decision = $1, reviewer_id = $2, decided_at = now()
     WHERE review_id = $3 AND user_id = $4 RETURNING *`,
    [decision, actorId, reviewId, userId]
  );
  if (!rows[0]) throw new AppError(404, 'Access review item not found');
  await writeAuditLog({ actorId, action: 'access_review.decide', entity: 'access_review_item', entityId: `${reviewId}:${userId}`, meta: { decision } });
  return rows[0];
}
export async function listSubprocessors() {
  const { rows } = await query(`SELECT * FROM subprocessors ORDER BY name`);
  return rows;
}
export async function createSubprocessor(data, actorId) {
  const { rows } = await query(
    `INSERT INTO subprocessors (name, purpose, data_categories, region, contract_file_key, reviewed_on)
     VALUES ($1,$2,$3,$4,$5,$6::date) RETURNING *`,
    [data.name, data.purpose, data.dataCategories, data.region ?? null, data.contractFileKey ?? null, data.reviewedOn ?? null]
  );
  await writeAuditLog({ actorId, action: 'security_register.subprocessor_create', entity: 'subprocessor', entityId: rows[0].id });
  return rows[0];
}
