import { query, tx } from '../../database/db.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';
import { diffDays } from '../../common/dates.js';

const WAITLIST_COLUMNS = `
  id, hotel_id, room_type_id,
  check_in::text AS check_in, check_out::text AS check_out,
  rooms, adults, children, contact_name, contact_email, contact_phone,
  status, notified_at, offer_expires_at, created_at
`;

export async function listWaitlist(hotelId, { status, room_type_id } = {}) {
  const conditions = ['hotel_id = $1'];
  const params = [hotelId];
  if (status) {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }
  if (room_type_id) {
    params.push(room_type_id);
    conditions.push(`room_type_id = $${params.length}`);
  }

  const { rows } = await query(
    `SELECT ${WAITLIST_COLUMNS}
     FROM waitlist_entries
     WHERE ${conditions.join(' AND ')}
     ORDER BY created_at ASC`,
    params
  );
  return rows;
}

export async function createWaitlistEntry(hotelId, data, actor) {
  const { rowCount: rtOk } = await query(
    `SELECT 1 FROM room_types WHERE id = $1 AND hotel_id = $2 AND deleted_at IS NULL`,
    [data.room_type_id, hotelId]
  );
  if (rtOk === 0) throw new AppError(400, 'Room type does not belong to this hotel');

  const { rows } = await query(
    `INSERT INTO waitlist_entries (
       hotel_id, room_type_id, check_in, check_out, rooms, adults, children,
       contact_name, contact_email, contact_phone
     )
     VALUES ($1,$2,$3::date,$4::date,$5,$6,$7,$8,$9,$10)
     RETURNING ${WAITLIST_COLUMNS}`,
    [
      hotelId,
      data.room_type_id,
      data.check_in,
      data.check_out,
      data.rooms,
      data.adults,
      data.children,
      data.contact_name,
      data.contact_email ?? null,
      data.contact_phone ?? null,
    ]
  );
  const entry = rows[0];

  await writeAuditLog({
    actorId: actor.id,
    action: 'waitlist.create',
    entity: 'waitlist_entry',
    entityId: entry.id,
    hotelId,
    meta: { room_type_id: entry.room_type_id, check_in: entry.check_in, check_out: entry.check_out },
  });
  return entry;
}

export async function updateWaitlistEntry(hotelId, id, data, actor) {
  const updated = await tx(async (client) => {
    const { rows: existingRows } = await client.query(
      `SELECT ${WAITLIST_COLUMNS} FROM waitlist_entries WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [id, hotelId]
    );
    const existing = existingRows[0];
    if (!existing) throw new AppError(404, 'Waitlist entry not found');

    const { rows } = await client.query(
      `UPDATE waitlist_entries
       SET status = $3, rooms = $4, adults = $5, children = $6,
           contact_name = $7, contact_email = $8, contact_phone = $9
       WHERE id = $1 AND hotel_id = $2
       RETURNING ${WAITLIST_COLUMNS}`,
      [
        id,
        hotelId,
        data.status ?? existing.status,
        data.rooms ?? existing.rooms,
        data.adults ?? existing.adults,
        data.children ?? existing.children,
        data.contact_name ?? existing.contact_name,
        data.contact_email !== undefined ? data.contact_email : existing.contact_email,
        data.contact_phone !== undefined ? data.contact_phone : existing.contact_phone,
      ]
    );
    return rows[0];
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'waitlist.update',
    entity: 'waitlist_entry',
    entityId: id,
    hotelId,
    meta: { updatedFields: Object.keys(data) },
  });
  return updated;
}

export async function deleteWaitlistEntry(hotelId, id, actor) {
  const { rows } = await query(
    `DELETE FROM waitlist_entries WHERE id = $1 AND hotel_id = $2 RETURNING id`,
    [id, hotelId]
  );
  if (rows.length === 0) throw new AppError(404, 'Waitlist entry not found');

  await writeAuditLog({
    actorId: actor.id,
    action: 'waitlist.delete',
    entity: 'waitlist_entry',
    entityId: id,
    hotelId,
  });
}

export async function matchWaitlistEntries(hotelId = null) {
  const matched = await tx(async (client) => {
    const { rows: entries } = await client.query(
      `SELECT id, hotel_id, room_type_id,
              check_in::text AS check_in, check_out::text AS check_out, rooms
       FROM waitlist_entries
       WHERE status = 'waiting' AND ($1::uuid IS NULL OR hotel_id = $1::uuid)
       ORDER BY created_at ASC
       FOR UPDATE SKIP LOCKED`,
      [hotelId]
    );

    const notified = [];
    for (const entry of entries) {
      const nights = diffDays(entry.check_in, entry.check_out);
      const { rows } = await client.query(
        `SELECT COUNT(*)::int AS nights_present,
                MIN(total_rooms - out_of_order + overbooking_allowance
                    - sold - held - group_blocked)::int AS min_avail,
                BOOL_OR(stop_sell) AS any_stop_sell
         FROM room_inventory
         WHERE hotel_id = $1
           AND room_type_id = $2
           AND stay_date >= $3::date
           AND stay_date < $4::date`,
        [entry.hotel_id, entry.room_type_id, entry.check_in, entry.check_out]
      );
      const avail = rows[0];
      if (avail && avail.nights_present === nights && !avail.any_stop_sell && avail.min_avail >= entry.rooms) {
        await client.query(
          `UPDATE waitlist_entries
           SET status = 'notified',
               notified_at = NOW(),
               offer_expires_at = NOW() + INTERVAL '24 hours'
           WHERE id = $1`,
          [entry.id]
        );
        await client.query(
          `INSERT INTO outbox_events (hotel_id, event_type, payload)
           VALUES ($1, 'waitlist.offer', $2::jsonb)`,
          [entry.hotel_id, JSON.stringify({ waitlist_id: entry.id })]
        );
        notified.push(entry.id);
      }
    }
    return notified;
  });

  return { notifiedCount: matched.length, ids: matched };
}

export async function expireWaitlistOffers() {
  const { rowCount } = await query(
    `UPDATE waitlist_entries
     SET status = 'expired'
     WHERE status = 'notified' AND offer_expires_at <= NOW()`
  );
  return { expiredCount: rowCount };
}
