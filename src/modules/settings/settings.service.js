import { query, tx } from '../../database/db.js';
import { cache } from '../../common/cache.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';
import { loadUserPermissions } from '../../common/permissions.js';
import { listRegistryMetadata, SETTINGS_REGISTRY } from './registry.js';

function cacheKeyFor(hotelId) {
  return `cfg:${hotelId || 'group'}`;
}

function invalidateSettingsCache(hotelId = null) {
  if (!hotelId) cache.deleteByPrefix('cfg:');
  else cache.delete(cacheKeyFor(hotelId));
}

export function getRegistry() {
  return listRegistryMetadata();
}

export async function getAllSettings(hotelId = null) {
  const ck = cacheKeyFor(hotelId);
  const cached = cache.get(ck);
  if (cached) return cached;

  const { rows } = await query(
    `SELECT scope_type, hotel_id, key, value, version, updated_at
     FROM settings
     WHERE scope_type = 'group' OR ($1::uuid IS NOT NULL AND hotel_id = $1::uuid)`,
    [hotelId]
  );

  const groupMap = new Map();
  const hotelMap = new Map();
  for (const r of rows) {
    if (r.scope_type === 'group') groupMap.set(r.key, r);
    else hotelMap.set(r.key, r);
  }

  const resolved = {};
  for (const [key, def] of Object.entries(SETTINGS_REGISTRY)) {
    const hRow = hotelMap.get(key);
    const gRow = groupMap.get(key);
    if (hRow) {
      resolved[key] = { value: def.sensitive ? '[REDACTED]' : hRow.value, source: 'hotel', version: hRow.version };
    } else if (gRow) {
      resolved[key] = { value: def.sensitive ? '[REDACTED]' : gRow.value, source: 'group', version: gRow.version };
    } else {
      resolved[key] = { value: def.sensitive ? '[REDACTED]' : def.default, source: 'default', version: 0 };
    }
  }
  cache.set(ck, resolved, 60_000);
  return resolved;
}

export async function getSetting(hotelId, key) {
  const def = SETTINGS_REGISTRY[key];
  if (!def) throw new AppError(400, `Unknown setting key: ${key}`);
  const { rows } = await query(
    `SELECT scope_type, value FROM settings
     WHERE key = $1 AND (scope_type = 'group' OR ($2::uuid IS NOT NULL AND hotel_id = $2::uuid))
     ORDER BY CASE WHEN scope_type = 'hotel' THEN 1 ELSE 2 END
     LIMIT 1`,
    [key, hotelId]
  );
  return rows[0] ? rows[0].value : def.default;
}

export async function setSetting(scopeType, hotelId, { key, value, expected_version, reason }, actor) {
  const def = SETTINGS_REGISTRY[key];
  if (!def) throw new AppError(400, `Unknown setting key: ${key}`);
  if (def.scope === 'group' && scopeType === 'hotel') {
    throw new AppError(400, `Setting '${key}' is group-scoped only`);
  }
  if (def.scope === 'hotel' && scopeType === 'group') {
    throw new AppError(400, `Setting '${key}' is hotel-scoped only`);
  }
  const parsed = def.schema.safeParse(value);
  if (!parsed.success) {
    throw new AppError(400, `Invalid value for '${key}': ${parsed.error.issues.map((i) => i.message).join(', ')}`);
  }

  if (def.sensitive && !actor.isSuperAdmin) {
    const perms = await loadUserPermissions(actor.id);
    const hasSens = perms.global.has('setting.edit_sensitive') || (hotelId && perms.byHotel.get(hotelId)?.has('setting.edit_sensitive'));
    if (!hasSens) throw new AppError(403, 'Missing permission: setting.edit_sensitive');
  }

  const result = await tx(async (client) => {
    const { rows: exRows } = await client.query(
      `SELECT id, value, version FROM settings
       WHERE scope_type = $1 AND COALESCE(hotel_id, '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE($2::uuid, '00000000-0000-0000-0000-000000000000'::uuid)
         AND key = $3
       FOR UPDATE`,
      [scopeType, hotelId, key]
    );
    const ex = exRows[0];
    if (expected_version !== undefined && ex && Number(ex.version) !== Number(expected_version)) {
      throw new AppError(409, `Version conflict (current=${ex.version}, expected=${expected_version})`);
    }

    let saved;
    if (ex) {
      const { rows } = await client.query(
        `UPDATE settings SET value = $2::jsonb, version = version + 1, updated_by = $3, updated_at = NOW()
         WHERE id = $1
         RETURNING id, scope_type, hotel_id, key, value, version, updated_at`,
        [ex.id, JSON.stringify(parsed.data), actor.id]
      );
      saved = rows[0];
    } else {
      const { rows } = await client.query(
        `INSERT INTO settings (scope_type, hotel_id, key, value, version, updated_by)
         VALUES ($1,$2,$3,$4::jsonb,1,$5)
         RETURNING id, scope_type, hotel_id, key, value, version, updated_at`,
        [scopeType, hotelId, key, JSON.stringify(parsed.data), actor.id]
      );
      saved = rows[0];
    }

    await client.query(
      `INSERT INTO setting_history (scope_type, hotel_id, key, old_value, new_value, changed_by, reason)
       VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7)`,
      [scopeType, hotelId, key, ex ? JSON.stringify(ex.value) : null, JSON.stringify(parsed.data), actor.id, reason ?? null]
    );
    return saved;
  });

  invalidateSettingsCache(scopeType === 'group' ? null : hotelId);
  await writeAuditLog({ actorId: actor.id, action: 'setting.update', entity: 'setting', entityId: key, hotelId, meta: { scopeType, version: result.version } });
  return { ...result, value: def.sensitive ? '[REDACTED]' : result.value };
}

export async function revertHotelSetting(hotelId, key, actor) {
  const { rowCount } = await query(
    `DELETE FROM settings WHERE scope_type = 'hotel' AND hotel_id = $1 AND key = $2`,
    [hotelId, key]
  );
  if (rowCount === 0) throw new AppError(404, 'Hotel setting override not found');
  invalidateSettingsCache(hotelId);
  await writeAuditLog({ actorId: actor.id, action: 'setting.revert', entity: 'setting', entityId: key, hotelId });
}

export async function listSettingHistory(hotelId, { key } = {}) {
  const conditions = ['(hotel_id = $1 OR hotel_id IS NULL)'];
  const params = [hotelId];
  if (key) {
    params.push(key);
    conditions.push(`key = $${params.length}`);
  }
  const { rows } = await query(
    `SELECT id, scope_type, hotel_id, key, old_value, new_value, changed_by, reason, changed_at
     FROM setting_history WHERE ${conditions.join(' AND ')}
     ORDER BY changed_at DESC LIMIT 100`,
    params
  );
  return rows;
}

// ==================== NUMBERING FORMATS ====================

export async function listNumberingFormats(hotelId) {
  const { rows } = await query(
    `SELECT hotel_id, doc_type, pattern, prefix, reset_period
     FROM numbering_formats WHERE hotel_id = $1 ORDER BY doc_type`,
    [hotelId]
  );
  return rows;
}

export async function upsertNumberingFormat(hotelId, data, actor) {
  const { rows } = await query(
    `INSERT INTO numbering_formats (hotel_id, doc_type, pattern, prefix, reset_period)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (hotel_id, doc_type) DO UPDATE SET
       pattern = EXCLUDED.pattern, prefix = EXCLUDED.prefix, reset_period = EXCLUDED.reset_period
     RETURNING hotel_id, doc_type, pattern, prefix, reset_period`,
    [hotelId, data.doc_type, data.pattern, data.prefix, data.reset_period]
  );
  await writeAuditLog({ actorId: actor.id, action: 'numbering_format.update', entity: 'numbering_format', entityId: `${hotelId}:${data.doc_type}`, hotelId, meta: data });
  return rows[0];
}

// ==================== FEATURE FLAGS ====================

export async function listFeatureFlags() {
  const all = await getAllSettings(null);
  return Object.entries(all)
    .filter(([k]) => k.startsWith('feature.'))
    .map(([key, info]) => ({ key, enabled: info.value, source: info.source, version: info.version }));
}
