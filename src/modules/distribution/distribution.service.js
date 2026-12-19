import crypto from 'node:crypto';
import { query, tx } from '../../database/db.js';
import { cache } from '../../common/cache.js';
import { encryptSecret } from '../../common/crypto.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';
import { addDays, getHotelLocalDate, round2 } from '../../common/dates.js';
import { enqueueOutboxEvent } from '../../common/outbox.js';
import { calculateQuote } from '../pricing/pricing.service.js';
import { cancelReservation, createReservation } from '../reservations/reservations.service.js';
import { getChannelAdapter, redactSensitive, verifyChannelWebhook } from './adapters.js';

const MAX_CONSECUTIVE_FAILURES = 5;
const PUBLIC_AVAIL_CAP = 5;

const HC_PUBLIC_COLUMNS = `
  hc.id, hc.hotel_id, hc.channel_id, c.code AS channel_code, c.name AS channel_name,
  c.channel_type, c.adapter_key, hc.external_hotel_id, hc.status, hc.sync_enabled,
  hc.markup_type, hc.markup_value, hc.commission_percent, hc.config,
  hc.consecutive_failures, hc.last_ari_sync_at, hc.last_booking_pull_at
`;

function hashApiKey(rawKey) {
  return crypto.createHash('sha256').update(String(rawKey)).digest('hex');
}

export function applyChannelMarkup(basePrice, markupType, markupValue) {
  const price = Number(basePrice);
  const val = Number(markupValue ?? 0);
  if (markupType === 'fixed') return round2(Math.max(0, price + val));
  return round2(Math.max(0, price * (1 + val / 100)));
}

/**
 * Merges overlapping or adjacent date ranges for the same (room_type_id, rate_plan_id).
 */
export function mergeDateRanges(ranges) {
  const byKey = new Map();
  for (const r of ranges) {
    const key = `${r.room_type_id}|${r.rate_plan_id ?? 'null'}`;
    const arr = byKey.get(key) ?? [];
    arr.push({
      room_type_id: r.room_type_id,
      rate_plan_id: r.rate_plan_id ?? null,
      from_date: r.from_date,
      to_date: r.to_date,
    });
    byKey.set(key, arr);
  }

  const merged = [];
  for (const list of byKey.values()) {
    list.sort((a, b) => a.from_date.localeCompare(b.from_date));
    let cur = { ...list[0] };
    for (let i = 1; i < list.length; i += 1) {
      const next = list[i];
      if (next.from_date <= addDays(cur.to_date, 1)) {
        if (next.to_date > cur.to_date) cur.to_date = next.to_date;
      } else {
        merged.push(cur);
        cur = { ...next };
      }
    }
    merged.push(cur);
  }
  return merged;
}

// ==================== CHANNELS CATALOGUE ====================

export async function listChannels() {
  const { rows } = await query(
    `SELECT id, code, name, channel_type, adapter_key, is_active FROM channels ORDER BY name`
  );
  return rows;
}

export async function createChannel(data, actor) {
  try {
    const { rows } = await query(
      `INSERT INTO channels (code, name, channel_type, adapter_key, is_active)
       VALUES ($1,$2,$3,$4,$5)
       RETURNING id, code, name, channel_type, adapter_key, is_active`,
      [data.code, data.name, data.channel_type, data.adapter_key, data.is_active]
    );
    await writeAuditLog({ actorId: actor.id, action: 'channel.create', entity: 'channel', entityId: rows[0].id, meta: { code: data.code } });
    return rows[0];
  } catch (err) {
    if (err?.code === '23505') throw new AppError(409, 'Channel code already exists');
    throw err;
  }
}

export async function updateChannel(id, data, actor) {
  const { rows: existingRows } = await query(`SELECT id, code, name, channel_type, adapter_key, is_active FROM channels WHERE id = $1`, [id]);
  const ex = existingRows[0];
  if (!ex) throw new AppError(404, 'Channel not found');
  const { rows } = await query(
    `UPDATE channels SET code = $2, name = $3, channel_type = $4, adapter_key = $5, is_active = $6
     WHERE id = $1 RETURNING id, code, name, channel_type, adapter_key, is_active`,
    [id, data.code ?? ex.code, data.name ?? ex.name, data.channel_type ?? ex.channel_type, data.adapter_key ?? ex.adapter_key, data.is_active ?? ex.is_active]
  );
  await writeAuditLog({ actorId: actor.id, action: 'channel.update', entity: 'channel', entityId: id });
  return rows[0];
}

// ==================== HOTEL CHANNELS & MAPPINGS ====================

export async function listHotelChannels(hotelId) {
  const { rows } = await query(
    `SELECT ${HC_PUBLIC_COLUMNS}
     FROM hotel_channels hc
     JOIN channels c ON c.id = hc.channel_id
     WHERE hc.hotel_id = $1
     ORDER BY c.name`,
    [hotelId]
  );
  return rows;
}

export async function getHotelChannel(hotelId, id) {
  const { rows } = await query(
    `SELECT ${HC_PUBLIC_COLUMNS}
     FROM hotel_channels hc
     JOIN channels c ON c.id = hc.channel_id
     WHERE hc.id = $1 AND hc.hotel_id = $2`,
    [id, hotelId]
  );
  if (rows.length === 0) throw new AppError(404, 'Hotel channel not found');
  return rows[0];
}

export async function createHotelChannel(hotelId, data, actor) {
  const encCreds = encryptSecret(JSON.stringify(data.credentials ?? {}));
  let hc;
  try {
    const { rows } = await query(
      `INSERT INTO hotel_channels (
         hotel_id, channel_id, external_hotel_id, credentials_encrypted, status,
         sync_enabled, markup_type, markup_value, commission_percent, config
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)
       RETURNING id`,
      [
        hotelId,
        data.channel_id,
        data.external_hotel_id ?? null,
        encCreds,
        data.status,
        data.sync_enabled,
        data.markup_type,
        data.markup_value,
        data.commission_percent,
        JSON.stringify(data.config ?? {}),
      ]
    );
    hc = await getHotelChannel(hotelId, rows[0].id);
  } catch (err) {
    if (err?.code === '23505') throw new AppError(409, 'Channel is already connected to this hotel');
    throw err;
  }
  await writeAuditLog({ actorId: actor.id, action: 'hotel_channel.create', entity: 'hotel_channel', entityId: hc.id, hotelId });
  return hc;
}

export async function updateHotelChannel(hotelId, id, data, actor) {
  const ex = await getHotelChannel(hotelId, id);
  const encCreds = data.credentials !== undefined ? encryptSecret(JSON.stringify(data.credentials)) : null;

  await query(
    `UPDATE hotel_channels
     SET external_hotel_id = $3,
         credentials_encrypted = COALESCE($4, credentials_encrypted),
         status = $5,
         sync_enabled = $6,
         markup_type = $7,
         markup_value = $8,
         commission_percent = $9,
         config = $10::jsonb,
         consecutive_failures = CASE WHEN $5 = 'active' THEN 0 ELSE consecutive_failures END
     WHERE id = $1 AND hotel_id = $2`,
    [
      id,
      hotelId,
      data.external_hotel_id !== undefined ? data.external_hotel_id : ex.external_hotel_id,
      encCreds,
      data.status ?? ex.status,
      data.sync_enabled ?? ex.sync_enabled,
      data.markup_type ?? ex.markup_type,
      data.markup_value ?? ex.markup_value,
      data.commission_percent ?? ex.commission_percent,
      JSON.stringify(data.config ?? ex.config ?? {}),
    ]
  );
  await writeAuditLog({ actorId: actor.id, action: 'hotel_channel.update', entity: 'hotel_channel', entityId: id, hotelId, meta: { updatedFields: Object.keys(data) } });
  return getHotelChannel(hotelId, id);
}

export async function deleteHotelChannel(hotelId, id, actor) {
  const { rowCount } = await query(`DELETE FROM hotel_channels WHERE id = $1 AND hotel_id = $2`, [id, hotelId]);
  if (rowCount === 0) throw new AppError(404, 'Hotel channel not found');
  await writeAuditLog({ actorId: actor.id, action: 'hotel_channel.delete', entity: 'hotel_channel', entityId: id, hotelId });
}

export async function testHotelChannelConnection(hotelId, id) {
  const hc = await getHotelChannel(hotelId, id);
  const adapter = getChannelAdapter(hc.adapter_key);
  const res = await adapter.testConnection({ hotelChannel: hc });
  return res;
}

export async function setRoomMappings(hotelId, id, mappings, actor) {
  await getHotelChannel(hotelId, id);
  await tx(async (client) => {
    for (const m of mappings) {
      const { rowCount } = await client.query(
        `SELECT 1 FROM room_types WHERE id = $1 AND hotel_id = $2 AND deleted_at IS NULL`,
        [m.room_type_id, hotelId]
      );
      if (rowCount === 0) throw new AppError(400, 'Room type does not belong to this hotel');
    }
    await client.query(`DELETE FROM channel_room_mappings WHERE hotel_channel_id = $1`, [id]);
    for (const m of mappings) {
      await client.query(
        `INSERT INTO channel_room_mappings (hotel_channel_id, room_type_id, external_room_code)
         VALUES ($1,$2,$3)`,
        [id, m.room_type_id, m.external_room_code]
      );
    }
  });
  await writeAuditLog({ actorId: actor.id, action: 'channel_mapping.room_set', entity: 'hotel_channel', entityId: id, hotelId, meta: { count: mappings.length } });
  return { hotel_channel_id: id, mappings };
}

export async function setRateMappings(hotelId, id, mappings, actor) {
  await getHotelChannel(hotelId, id);
  await tx(async (client) => {
    for (const m of mappings) {
      const { rowCount: rtOk } = await client.query(
        `SELECT 1 FROM room_types WHERE id = $1 AND hotel_id = $2 AND deleted_at IS NULL`,
        [m.room_type_id, hotelId]
      );
      const { rowCount: rpOk } = await client.query(
        `SELECT 1 FROM rate_plans WHERE id = $1 AND hotel_id = $2 AND deleted_at IS NULL`,
        [m.rate_plan_id, hotelId]
      );
      if (rtOk === 0 || rpOk === 0) {
        throw new AppError(400, 'Room type or rate plan does not belong to this hotel');
      }
    }
    await client.query(`DELETE FROM channel_rate_mappings WHERE hotel_channel_id = $1`, [id]);
    for (const m of mappings) {
      await client.query(
        `INSERT INTO channel_rate_mappings (hotel_channel_id, room_type_id, rate_plan_id, external_rate_code, is_active)
         VALUES ($1,$2,$3,$4,$5)`,
        [id, m.room_type_id, m.rate_plan_id, m.external_rate_code, m.is_active]
      );
    }
  });
  await writeAuditLog({ actorId: actor.id, action: 'channel_mapping.rate_set', entity: 'hotel_channel', entityId: id, hotelId, meta: { count: mappings.length } });
  return { hotel_channel_id: id, mappings };
}

// ==================== DIRTY RANGES & ARI SYNC ====================

export async function handleAriChangedEvent(event) {
  const hotelId = event.hotel_id;
  const { room_type_id, rate_plan_id = null, from_date, to_date } = event.payload || {};
  if (!hotelId || !room_type_id || !from_date || !to_date) return { marked: 0 };

  const { rows: channels } = await query(
    `SELECT hc.id
     FROM hotel_channels hc
     JOIN channel_room_mappings rm ON rm.hotel_channel_id = hc.id AND rm.room_type_id = $2
     WHERE hc.hotel_id = $1 AND hc.status = 'active' AND hc.sync_enabled = TRUE`,
    [hotelId, room_type_id]
  );

  for (const ch of channels) {
    await query(
      `INSERT INTO channel_dirty_ranges (hotel_channel_id, room_type_id, rate_plan_id, from_date, to_date)
       VALUES ($1,$2,$3,$4::date,$5::date)`,
      [ch.id, room_type_id, rate_plan_id, from_date, to_date]
    );
  }
  return { marked: channels.length };
}

export async function pushChannelAri(hotelId, hotelChannelId, { mode = 'delta', from, to } = {}) {
  const hc = await getHotelChannel(hotelId, hotelChannelId);
  if (hc.status === 'paused') {
    throw new AppError(409, 'Channel is paused; resume before syncing');
  }

  let rawRanges = [];
  let dirtyIds = [];
  if (mode === 'full') {
    const start = from ?? getHotelLocalDate('Asia/Kolkata');
    const end = to ?? addDays(start, 30);
    const { rows: mappings } = await query(
      `SELECT room_type_id, rate_plan_id FROM channel_rate_mappings WHERE hotel_channel_id = $1 AND is_active = TRUE`,
      [hotelChannelId]
    );
    rawRanges = mappings.map((m) => ({ ...m, from_date: start, to_date: end }));
  } else {
    const { rows } = await query(
      `SELECT id, room_type_id, rate_plan_id, from_date::text AS from_date, to_date::text AS to_date
       FROM channel_dirty_ranges
       WHERE hotel_channel_id = $1
       ORDER BY id ASC`,
      [hotelChannelId]
    );
    dirtyIds = rows.map((r) => r.id);
    rawRanges = rows;
  }

  const merged = mergeDateRanges(rawRanges);
  if (merged.length === 0) return { synced_ranges: 0, updates: 0 };

  const updates = [];
  for (const r of merged) {
    const { rows: invRows } = await query(
      `SELECT stay_date::text AS stay_date,
              GREATEST(0, total_rooms - out_of_order + overbooking_allowance - sold - held - group_blocked)::int AS available,
              stop_sell
       FROM room_inventory
       WHERE hotel_id = $1 AND room_type_id = $2
         AND stay_date BETWEEN $3::date AND $4::date`,
      [hotelId, r.room_type_id, r.from_date, r.to_date]
    );

    let rateByDate = new Map();
    if (r.rate_plan_id) {
      const { rows: drRows } = await query(
        `SELECT stay_date::text AS stay_date, base_rate, stop_sell, closed_to_arrival, closed_to_departure, min_los, max_los
         FROM daily_rates
         WHERE hotel_id = $1 AND room_type_id = $2 AND rate_plan_id = $3
           AND stay_date BETWEEN $4::date AND $5::date`,
        [hotelId, r.room_type_id, r.rate_plan_id, r.from_date, r.to_date]
      );
      rateByDate = new Map(drRows.map((d) => [d.stay_date, d]));
    }

    for (const inv of invRows) {
      const dr = rateByDate.get(inv.stay_date);
      updates.push({
        room_type_id: r.room_type_id,
        rate_plan_id: r.rate_plan_id,
        stay_date: inv.stay_date,
        available: inv.available,
        stop_sell: Boolean(inv.stop_sell || dr?.stop_sell),
        rate: dr ? applyChannelMarkup(dr.base_rate, hc.markup_type, hc.markup_value) : null,
        cta: Boolean(dr?.closed_to_arrival),
        ctd: Boolean(dr?.closed_to_departure),
        min_los: dr?.min_los ?? null,
        max_los: dr?.max_los ?? null,
      });
    }
  }

  const startedAt = Date.now();
  const adapter = getChannelAdapter(hc.adapter_key);
  try {
    const res = await adapter.pushAri({ hotelChannel: hc, updates });
    await query(
      `INSERT INTO channel_messages (
         hotel_channel_id, direction, message_type, external_ref, http_status,
         request_body, response_body, duration_ms
       )
       VALUES ($1,'out','ari_push',$2,$3,$4,$5,$6)`,
      [
        hotelChannelId,
        res.external_ref ?? null,
        res.http_status ?? 200,
        JSON.stringify(redactSensitive({ range_count: merged.length, update_count: updates.length })),
        JSON.stringify(redactSensitive(res.response ?? {})),
        Date.now() - startedAt,
      ]
    );
    if (dirtyIds.length > 0) {
      await query(`DELETE FROM channel_dirty_ranges WHERE id = ANY($1::bigint[])`, [dirtyIds]);
    }
    await query(
      `UPDATE hotel_channels SET last_ari_sync_at = NOW(), consecutive_failures = 0 WHERE id = $1`,
      [hotelChannelId]
    );
    return { synced_ranges: merged.length, updates: updates.length, external_ref: res.external_ref };
  } catch (err) {
    await query(
      `INSERT INTO channel_messages (
         hotel_channel_id, direction, message_type, http_status, request_body, response_body, duration_ms
       )
       VALUES ($1,'out','ari_push',500,$2,$3,$4)`,
      [
        hotelChannelId,
        JSON.stringify({ range_count: merged.length }),
        JSON.stringify({ error: (err?.message || 'Push failed').slice(0, 300) }),
        Date.now() - startedAt,
      ]
    );
    const { rows: failRows } = await query(
      `UPDATE hotel_channels
       SET consecutive_failures = consecutive_failures + 1,
           status = CASE WHEN consecutive_failures + 1 >= $2 THEN 'paused' ELSE status END
       WHERE id = $1
       RETURNING consecutive_failures, status`,
      [hotelChannelId, MAX_CONSECUTIVE_FAILURES]
    );
    if (failRows[0]?.status === 'paused') {
      await tx((client) =>
        enqueueOutboxEvent(client, {
          hotelId,
          eventType: 'channel.paused',
          payload: { hotel_channel_id: hotelChannelId, channel_code: hc.channel_code, failures: failRows[0].consecutive_failures },
        })
      );
    }
    throw err;
  }
}

export async function listChannelMessages(hotelId, hotelChannelId) {
  await getHotelChannel(hotelId, hotelChannelId);
  const { rows } = await query(
    `SELECT id, hotel_channel_id, direction, message_type, external_ref, http_status,
            request_body, response_body, duration_ms, created_at
     FROM channel_messages
     WHERE hotel_channel_id = $1
     ORDER BY created_at DESC LIMIT 100`,
    [hotelChannelId]
  );
  return rows;
}

// ==================== BOOKING IMPORT (WEBHOOK) ====================

export async function ingestChannelBookingWebhook(channelCode, rawBody, signature, payload) {
  if (!verifyChannelWebhook(rawBody, signature)) {
    throw new AppError(401, 'Invalid channel webhook signature');
  }

  const { rows: hcRows } = await query(
    `SELECT hc.id, hc.hotel_id, hc.commission_percent, c.adapter_key
     FROM hotel_channels hc
     JOIN channels c ON c.id = hc.channel_id
     WHERE c.code = $1 AND hc.status IN ('testing','active')
     LIMIT 1`,
    [channelCode.toLowerCase()]
  );
  const hc = hcRows[0];
  if (!hc) throw new AppError(404, 'Active hotel channel not found for this code');

  const { rows: existingRows } = await query(
    `SELECT id, external_version, reservation_id, status
     FROM channel_reservations
     WHERE hotel_channel_id = $1 AND external_booking_id = $2`,
    [hc.id, payload.external_booking_id]
  );
  const existing = existingRows[0];

  // Ignore duplicate or stale out-of-order versions.
  if (existing) {
    const oldVer = Number(existing.external_version ?? 0);
    const newVer = Number(payload.external_version ?? 0);
    if (
      payload.action !== 'cancel' &&
      !Number.isNaN(oldVer) &&
      !Number.isNaN(newVer) &&
      newVer <= oldVer &&
      existing.status !== 'error' &&
      existing.status !== 'conflict'
    ) {
      return { id: existing.id, status: existing.status, ignored_stale: true };
    }
  }

  const { rows: upserted } = await query(
    `INSERT INTO channel_reservations (
       hotel_channel_id, external_booking_id, external_version, status, raw_payload
     )
     VALUES ($1,$2,$3,'received',$4::jsonb)
     ON CONFLICT (hotel_channel_id, external_booking_id) DO UPDATE SET
       external_version = EXCLUDED.external_version,
       raw_payload = EXCLUDED.raw_payload,
       error = NULL
     RETURNING id, reservation_id`,
    [hc.id, payload.external_booking_id, payload.external_version, JSON.stringify(redactSensitive(payload))]
  );
  const crId = upserted[0].id;
  const linkedReservationId = upserted[0].reservation_id ?? existing?.reservation_id ?? null;

  await query(
    `INSERT INTO channel_messages (hotel_channel_id, direction, message_type, external_ref, http_status, request_body)
     VALUES ($1,'in',$2,$3,200,$4)`,
    [hc.id, `booking_${payload.action}`, payload.external_booking_id, JSON.stringify(redactSensitive(payload))]
  );

  const systemActor = { id: null, isSuperAdmin: true };

  if (payload.action === 'cancel') {
    if (!linkedReservationId) {
      await query(`UPDATE channel_reservations SET status = 'cancelled', imported_at = NOW() WHERE id = $1`, [crId]);
      return { id: crId, status: 'cancelled' };
    }
    await cancelReservation(hc.hotel_id, linkedReservationId, { reason: `Channel cancel (${channelCode})` }, systemActor);
    await query(`UPDATE channel_reservations SET status = 'cancelled', imported_at = NOW() WHERE id = $1`, [crId]);
    return { id: crId, status: 'cancelled', reservation_id: linkedReservationId };
  }

  const { rows: mapRows } = await query(
    `SELECT crm.room_type_id, crm.rate_plan_id
     FROM channel_rate_mappings crm
     JOIN channel_room_mappings rm
       ON rm.hotel_channel_id = crm.hotel_channel_id AND rm.room_type_id = crm.room_type_id
     WHERE crm.hotel_channel_id = $1
       AND rm.external_room_code = $2
       AND crm.external_rate_code = $3
       AND crm.is_active = TRUE
     LIMIT 1`,
    [hc.id, payload.external_room_code, payload.external_rate_code]
  );
  const mapping = mapRows[0];
  if (!mapping) {
    await query(
      `UPDATE channel_reservations SET status = 'error', error = 'Unmapped room or rate code' WHERE id = $1`,
      [crId]
    );
    return { id: crId, status: 'error', error: 'Unmapped room or rate code' };
  }

  try {
    const res = await createReservation(
      hc.hotel_id,
      {
        source: 'ota',
        status: 'confirmed',
        contact_name: payload.guest.name,
        contact_email: payload.guest.email ?? `${payload.external_booking_id}@ota.local`,
        contact_phone: payload.guest.phone,
        channel_ref: payload.external_booking_id,
        rooms: [
          {
            room_type_id: mapping.room_type_id,
            rate_plan_id: mapping.rate_plan_id,
            check_in: payload.check_in,
            check_out: payload.check_out,
            adults: payload.adults,
            children: payload.children,
            ...(payload.total_price !== undefined ? { override_total: payload.total_price } : {}),
          },
        ],
      },
      systemActor,
      `${channelCode}:${payload.external_booking_id}`
    );

    const status = res.replayed ? 'imported' : (existing ? 'modified' : 'imported');
    await query(
      `UPDATE channel_reservations SET reservation_id = $2, status = $3, error = NULL, imported_at = NOW() WHERE id = $1`,
      [crId, res.reservation.id, status]
    );
    return { id: crId, status, reservation_id: res.reservation.id, replayed: res.replayed };
  } catch (err) {
    const isConflict = err?.statusCode === 409;
    await query(
      `UPDATE channel_reservations SET status = $2, error = $3 WHERE id = $1`,
      [crId, isConflict ? 'conflict' : 'error', (err?.message || 'Import failed').slice(0, 500)]
    );
    if (isConflict) {
      await tx((client) =>
        enqueueOutboxEvent(client, {
          hotelId: hc.hotel_id,
          eventType: 'channel.conflict',
          payload: {
            hotel_channel_id: hc.id,
            channel_code: channelCode,
            external_booking_id: payload.external_booking_id,
            reason: err.message,
          },
        })
      );
    }
    return { id: crId, status: isConflict ? 'conflict' : 'error', error: err.message };
  }
}

export async function listChannelReservations(hotelId, { status } = {}) {
  const conditions = ['hc.hotel_id = $1'];
  const params = [hotelId];
  if (status) {
    params.push(status);
    conditions.push(`cr.status = $${params.length}`);
  }
  const { rows } = await query(
    `SELECT cr.id, cr.hotel_channel_id, c.code AS channel_code, cr.external_booking_id,
            cr.external_version, cr.reservation_id, cr.status, cr.error,
            cr.received_at, cr.imported_at
     FROM channel_reservations cr
     JOIN hotel_channels hc ON hc.id = cr.hotel_channel_id
     JOIN channels c ON c.id = hc.channel_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY cr.received_at DESC LIMIT 200`,
    params
  );
  return rows;
}

export async function getChannelHealth(hotelId) {
  const { rows } = await query(
    `SELECT ${HC_PUBLIC_COLUMNS},
            (SELECT count(*)::int FROM channel_dirty_ranges dr WHERE dr.hotel_channel_id = hc.id) AS pending_dirty_ranges,
            (SELECT count(*)::int FROM channel_reservations cr WHERE cr.hotel_channel_id = hc.id AND cr.status = 'conflict') AS conflicts,
            (SELECT count(*)::int FROM channel_reservations cr WHERE cr.hotel_channel_id = hc.id AND cr.status = 'error') AS errors
     FROM hotel_channels hc
     JOIN channels c ON c.id = hc.channel_id
     WHERE hc.hotel_id = $1
     ORDER BY c.name`,
    [hotelId]
  );
  return rows;
}

// ==================== API KEYS ====================

export async function listApiKeys(hotelId) {
  const { rows } = await query(
    `SELECT id, hotel_id, name, key_prefix, scopes, allowed_origins, rate_limit_per_min, is_active, last_used_at, created_at
     FROM api_keys WHERE hotel_id = $1 ORDER BY created_at DESC`,
    [hotelId]
  );
  return rows;
}

export async function createApiKey(hotelId, data, actor) {
  const rawKey = `hk_live_${crypto.randomBytes(24).toString('base64url')}`;
  const keyPrefix = rawKey.slice(0, 14);
  const keyHash = hashApiKey(rawKey);
  const { rows } = await query(
    `INSERT INTO api_keys (
       hotel_id, name, key_prefix, key_hash, scopes, allowed_origins, rate_limit_per_min, created_by
     )
     VALUES ($1,$2,$3,$4,$5::text[],$6::text[],$7,$8)
     RETURNING id, hotel_id, name, key_prefix, scopes, allowed_origins, rate_limit_per_min, is_active, created_at`,
    [hotelId, data.name, keyPrefix, keyHash, data.scopes, data.allowed_origins, data.rate_limit_per_min, actor.id]
  );
  await writeAuditLog({ actorId: actor.id, action: 'api_key.create', entity: 'api_key', entityId: rows[0].id, hotelId, meta: { name: data.name } });
  // Raw key is returned ONCE here and never stored or shown again.
  return { ...rows[0], api_key: rawKey };
}

export async function revokeApiKey(hotelId, id, actor) {
  const { rowCount } = await query(
    `UPDATE api_keys SET is_active = FALSE WHERE id = $1 AND hotel_id = $2`,
    [id, hotelId]
  );
  if (rowCount === 0) throw new AppError(404, 'API key not found');
  await writeAuditLog({ actorId: actor.id, action: 'api_key.revoke', entity: 'api_key', entityId: id, hotelId });
}

const rateBuckets = new Map();

export function requireApiKey(scope) {
  return async (req, _res, next) => {
    try {
      const rawKey = req.headers['x-api-key'];
      if (!rawKey || typeof rawKey !== 'string') {
        throw new AppError(401, 'Missing x-api-key header');
      }
      const keyHash = hashApiKey(rawKey);
      const { rows } = await query(
        `SELECT id, hotel_id, scopes, allowed_origins, rate_limit_per_min, is_active
         FROM api_keys WHERE key_hash = $1`,
        [keyHash]
      );
      const key = rows[0];
      if (!key || !key.is_active) throw new AppError(401, 'Invalid or revoked API key');
      if (scope && !key.scopes.includes(scope)) throw new AppError(403, `API key missing scope: ${scope}`);

      const origin = req.headers.origin;
      if (origin && Array.isArray(key.allowed_origins) && key.allowed_origins.length > 0 && !key.allowed_origins.includes(origin)) {
        throw new AppError(403, 'Origin not allowed for this API key');
      }

      const nowMin = Math.floor(Date.now() / 60_000);
      const bucketKey = `${key.id}:${nowMin}`;
      const count = (rateBuckets.get(bucketKey) ?? 0) + 1;
      if (count > key.rate_limit_per_min) {
        throw new AppError(429, 'API key rate limit exceeded');
      }
      rateBuckets.set(bucketKey, count);

      await query(`UPDATE api_keys SET last_used_at = NOW() WHERE id = $1`, [key.id]);
      req.apiKey = key;
      next();
    } catch (err) {
      next(err);
    }
  };
}

// ==================== PUBLIC BOOKING ENGINE ====================

async function getHotelByCodeForKey(code, apiKey) {
  const { rows } = await query(
    `SELECT id, code, name, currency_code, timezone FROM hotels WHERE upper(code) = upper($1) AND deleted_at IS NULL`,
    [code]
  );
  const hotel = rows[0];
  if (!hotel || hotel.id !== apiKey.hotel_id) {
    throw new AppError(404, 'Hotel not found');
  }
  return hotel;
}

export async function publicSearchAvailability(code, { checkIn, checkOut, adults, children }, apiKey) {
  const hotel = await getHotelByCodeForKey(code, apiKey);
  const cacheKey = `pub:avail:${hotel.id}:${checkIn}:${checkOut}:${adults}:${children}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const { rows } = await query(
    `SELECT rt.code AS room_type_code, rt.name, rt.max_occupancy,
            LEAST($5::int, MIN(GREATEST(0, ri.total_rooms - ri.out_of_order - ri.sold - ri.held - ri.group_blocked)))::int AS available
     FROM room_types rt
     JOIN room_inventory ri ON ri.room_type_id = rt.id
     WHERE rt.hotel_id = $1
       AND rt.deleted_at IS NULL
       AND rt.is_active = TRUE
       AND rt.max_occupancy >= $2
       AND ri.stay_date >= $3::date AND ri.stay_date < $4::date
       AND ri.stop_sell = FALSE
     GROUP BY rt.id, rt.code, rt.name, rt.max_occupancy
     HAVING count(*) = ($4::date - $3::date)
        AND MIN(GREATEST(0, ri.total_rooms - ri.out_of_order - ri.sold - ri.held - ri.group_blocked)) > 0`,
    [hotel.id, adults + children, checkIn, checkOut, PUBLIC_AVAIL_CAP]
  );

  const payload = { hotel: { code: hotel.code, name: hotel.name, currency: hotel.currency_code }, rooms: rows };
  cache.set(cacheKey, payload, 15_000);
  return payload;
}

export async function publicQuote(code, data, apiKey) {
  const hotel = await getHotelByCodeForKey(code, apiKey);
  const { rows: rtRows } = await query(
    `SELECT id FROM room_types WHERE hotel_id = $1 AND upper(code) = upper($2) AND deleted_at IS NULL`,
    [hotel.id, data.room_type_code]
  );
  const { rows: rpRows } = await query(
    `SELECT id FROM rate_plans WHERE hotel_id = $1 AND upper(code) = upper($2) AND deleted_at IS NULL AND is_public = TRUE`,
    [hotel.id, data.rate_plan_code]
  );
  if (!rtRows[0] || !rpRows[0]) throw new AppError(404, 'Room type or rate plan not found');

  const quote = await calculateQuote(hotel.id, {
    room_type_id: rtRows[0].id,
    rate_plan_id: rpRows[0].id,
    check_in: data.check_in,
    check_out: data.check_out,
    adults: data.adults,
    children: data.children,
  });
  return {
    currency: quote.currency,
    nights: quote.nights,
    subtotal: quote.subtotal,
    tax_total: quote.tax_total,
    total: quote.total,
  };
}

export async function publicCreateBooking(code, data, apiKey, idempotencyKey) {
  if (!idempotencyKey) throw new AppError(400, 'Idempotency-Key header is required');
  const hotel = await getHotelByCodeForKey(code, apiKey);
  const { rows: rtRows } = await query(
    `SELECT id FROM room_types WHERE hotel_id = $1 AND upper(code) = upper($2) AND deleted_at IS NULL`,
    [hotel.id, data.room_type_code]
  );
  const { rows: rpRows } = await query(
    `SELECT id FROM rate_plans WHERE hotel_id = $1 AND upper(code) = upper($2) AND deleted_at IS NULL AND is_public = TRUE`,
    [hotel.id, data.rate_plan_code]
  );
  if (!rtRows[0] || !rpRows[0]) throw new AppError(404, 'Room type or rate plan not found');

  const res = await createReservation(
    hotel.id,
    {
      source: 'website',
      status: 'confirmed',
      contact_name: data.contact_name,
      contact_email: data.contact_email,
      contact_phone: data.contact_phone,
      rooms: [
        {
          room_type_id: rtRows[0].id,
          rate_plan_id: rpRows[0].id,
          check_in: data.check_in,
          check_out: data.check_out,
          adults: data.adults,
          children: data.children,
        },
      ],
    },
    { id: null, isSuperAdmin: true },
    `web:${idempotencyKey}`
  );
  return {
    confirmation_no: res.reservation.confirmation_no,
    status: res.reservation.status,
    total_amount: res.reservation.total_amount,
    currency: hotel.currency_code,
    replayed: res.replayed,
  };
}
