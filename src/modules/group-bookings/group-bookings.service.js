import { query, tx } from '../../database/db.js';
import { invalidateHotelCache } from '../../common/cache.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';
import { getHotelLocalDate } from '../../common/dates.js';

const GROUP_COLUMNS = `
  id, hotel_id, name, organization, contact_name, contact_email, contact_phone,
  arrival_date::text AS arrival_date, departure_date::text AS departure_date,
  cutoff_date::text AS cutoff_date, status, notes, created_by, created_at
`;

async function releaseGroupBlocksInTx(client, hotelId, groupId) {
  const { rows: blocks } = await client.query(
    `SELECT id, room_type_id, stay_date::text AS stay_date, rooms_blocked, rooms_picked_up
     FROM group_blocks
     WHERE group_id = $1
     ORDER BY room_type_id, stay_date
     FOR UPDATE`,
    [groupId]
  );

  let releasedRooms = 0;
  for (const b of blocks) {
    const unpicked = b.rooms_blocked - b.rooms_picked_up;
    if (unpicked > 0) {
      await client.query(
        `UPDATE room_inventory
         SET group_blocked = GREATEST(0, group_blocked - $4)
         WHERE hotel_id = $1 AND room_type_id = $2 AND stay_date = $3::date`,
        [hotelId, b.room_type_id, b.stay_date, unpicked]
      );
      await client.query(
        `UPDATE group_blocks SET rooms_blocked = rooms_picked_up WHERE id = $1`,
        [b.id]
      );
      releasedRooms += unpicked;
    }
  }
  return releasedRooms;
}

export async function listGroupBookings(hotelId) {
  const { rows } = await query(
    `SELECT ${GROUP_COLUMNS}
     FROM group_bookings
     WHERE hotel_id = $1
     ORDER BY arrival_date DESC, created_at DESC`,
    [hotelId]
  );
  return rows;
}

export async function getGroupBookingById(hotelId, id, executor = { query }) {
  const { rows } = await executor.query(
    `SELECT ${GROUP_COLUMNS} FROM group_bookings WHERE id = $1 AND hotel_id = $2`,
    [id, hotelId]
  );
  const group = rows[0];
  if (!group) throw new AppError(404, 'Group booking not found');

  const { rows: blocks } = await executor.query(
    `SELECT gb.id, gb.group_id, gb.room_type_id, rt.code AS room_type_code, rt.name AS room_type_name,
            gb.stay_date::text AS stay_date, gb.rooms_blocked, gb.rooms_picked_up
     FROM group_blocks gb
     JOIN room_types rt ON rt.id = gb.room_type_id
     WHERE gb.group_id = $1
     ORDER BY gb.stay_date ASC, rt.code ASC`,
    [id]
  );

  return { ...group, blocks };
}

export async function createGroupBooking(hotelId, data, actor) {
  const { rowCount } = await query(
    `SELECT 1 FROM hotels WHERE id = $1 AND deleted_at IS NULL`,
    [hotelId]
  );
  if (rowCount === 0) throw new AppError(404, 'Hotel not found');

  const { rows } = await query(
    `INSERT INTO group_bookings (
       hotel_id, name, organization, contact_name, contact_email, contact_phone,
       arrival_date, departure_date, cutoff_date, status, notes, created_by
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8::date,$9::date,$10,$11,$12)
     RETURNING ${GROUP_COLUMNS}`,
    [
      hotelId,
      data.name,
      data.organization ?? null,
      data.contact_name ?? null,
      data.contact_email ?? null,
      data.contact_phone ?? null,
      data.arrival_date,
      data.departure_date,
      data.cutoff_date,
      data.status,
      data.notes ?? null,
      actor.id,
    ]
  );
  const group = rows[0];

  await writeAuditLog({
    actorId: actor.id,
    action: 'group_booking.create',
    entity: 'group_booking',
    entityId: group.id,
    hotelId,
    meta: { name: group.name, arrival_date: group.arrival_date, cutoff_date: group.cutoff_date },
  });

  return { ...group, blocks: [] };
}

export async function updateGroupBooking(hotelId, id, data, actor) {
  const updated = await tx(async (client) => {
    const { rows: existingRows } = await client.query(
      `SELECT ${GROUP_COLUMNS} FROM group_bookings WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [id, hotelId]
    );
    const existing = existingRows[0];
    if (!existing) throw new AppError(404, 'Group booking not found');

    const nextArrival = data.arrival_date ?? existing.arrival_date;
    const nextDeparture = data.departure_date ?? existing.departure_date;
    if (nextDeparture <= nextArrival) {
      throw new AppError(400, 'departure_date must be after arrival_date');
    }

    const nextStatus = data.status ?? existing.status;
    if (nextStatus === 'cancelled' && existing.status !== 'cancelled') {
      await releaseGroupBlocksInTx(client, hotelId, id);
    }

    await client.query(
      `UPDATE group_bookings
       SET name = $3, organization = $4, contact_name = $5,
           contact_email = $6, contact_phone = $7,
           arrival_date = $8::date, departure_date = $9::date,
           cutoff_date = $10::date, status = $11, notes = $12
       WHERE id = $1 AND hotel_id = $2`,
      [
        id,
        hotelId,
        data.name ?? existing.name,
        data.organization !== undefined ? data.organization : existing.organization,
        data.contact_name !== undefined ? data.contact_name : existing.contact_name,
        data.contact_email !== undefined ? data.contact_email : existing.contact_email,
        data.contact_phone !== undefined ? data.contact_phone : existing.contact_phone,
        nextArrival,
        nextDeparture,
        data.cutoff_date ?? existing.cutoff_date,
        nextStatus,
        data.notes !== undefined ? data.notes : existing.notes,
      ]
    );

    return getGroupBookingById(hotelId, id, client);
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'group_booking.update',
    entity: 'group_booking',
    entityId: id,
    hotelId,
    meta: { updatedFields: Object.keys(data) },
  });
  return updated;
}

export async function replaceGroupBlocks(hotelId, id, blocks, actor) {
  const deduped = Array.from(
    new Map(blocks.map((b) => [`${b.room_type_id}:${b.stay_date}`, b])).values()
  ).sort((a, b) => a.room_type_id.localeCompare(b.room_type_id) || a.stay_date.localeCompare(b.stay_date));

  const saved = await tx(async (client) => {
    const { rows: groupRows } = await client.query(
      `SELECT id, status FROM group_bookings WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [id, hotelId]
    );
    const group = groupRows[0];
    if (!group) throw new AppError(404, 'Group booking not found');
    if (!['tentative', 'definite'].includes(group.status)) {
      throw new AppError(409, `Cannot modify blocks when group status is '${group.status}'`);
    }

    const rtIds = [...new Set(deduped.map((b) => b.room_type_id))];
    if (rtIds.length > 0) {
      const { rows: rtRows } = await client.query(
        `SELECT id FROM room_types WHERE id = ANY($1::uuid[]) AND hotel_id = $2 AND deleted_at IS NULL`,
        [rtIds, hotelId]
      );
      if (rtRows.length !== rtIds.length) {
        throw new AppError(400, 'One or more room types do not belong to this hotel');
      }
    }

    const { rows: oldBlocks } = await client.query(
      `SELECT id, room_type_id, stay_date::text AS stay_date, rooms_blocked, rooms_picked_up
       FROM group_blocks
       WHERE group_id = $1
       ORDER BY room_type_id, stay_date
       FOR UPDATE`,
      [id]
    );
    const oldMap = new Map(oldBlocks.map((b) => [`${b.room_type_id}:${b.stay_date}`, b]));

    for (const old of oldBlocks) {
      const key = `${old.room_type_id}:${old.stay_date}`;
      const next = deduped.find((b) => `${b.room_type_id}:${b.stay_date}` === key);
      if (!next && old.rooms_picked_up > 0) {
        throw new AppError(409, `Cannot remove block on ${old.stay_date} with picked-up rooms`);
      }
      if (next && next.rooms_blocked < old.rooms_picked_up) {
        throw new AppError(
          409,
          `Cannot reduce block below picked-up count (${old.rooms_picked_up}) on ${old.stay_date}`
        );
      }
    }

    // Release old unpicked counts first, then re-reserve new unpicked counts atomically.
    for (const old of oldBlocks) {
      const unpicked = old.rooms_blocked - old.rooms_picked_up;
      if (unpicked > 0) {
        await client.query(
          `UPDATE room_inventory
           SET group_blocked = GREATEST(0, group_blocked - $4)
           WHERE hotel_id = $1 AND room_type_id = $2 AND stay_date = $3::date`,
          [hotelId, old.room_type_id, old.stay_date, unpicked]
        );
      }
    }

    await client.query(`DELETE FROM group_blocks WHERE group_id = $1`, [id]);

    for (const b of deduped) {
      const old = oldMap.get(`${b.room_type_id}:${b.stay_date}`);
      const pickedUp = old ? old.rooms_picked_up : 0;
      const toBlock = b.rooms_blocked - pickedUp;

      if (toBlock > 0) {
        const res = await client.query(
          `UPDATE room_inventory
           SET group_blocked = group_blocked + $4
           WHERE hotel_id = $1
             AND room_type_id = $2
             AND stay_date = $3::date
             AND (total_rooms - out_of_order + overbooking_allowance - sold - held - group_blocked) >= $4
           RETURNING stay_date`,
          [hotelId, b.room_type_id, b.stay_date, toBlock]
        );
        if (res.rowCount === 0) {
          throw new AppError(409, `Insufficient inventory to block ${toBlock} rooms on ${b.stay_date}`);
        }
      }

      await client.query(
        `INSERT INTO group_blocks (group_id, room_type_id, stay_date, rooms_blocked, rooms_picked_up)
         VALUES ($1, $2, $3::date, $4, $5)`,
        [id, b.room_type_id, b.stay_date, b.rooms_blocked, pickedUp]
      );
    }

    return getGroupBookingById(hotelId, id, client);
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'group_booking.replace_blocks',
    entity: 'group_booking',
    entityId: id,
    hotelId,
    meta: { count: deduped.length },
  });
  return saved;
}

export async function releaseGroupBooking(hotelId, id, actor = null) {
  const result = await tx(async (client) => {
    const { rows } = await client.query(
      `SELECT id, status FROM group_bookings WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [id, hotelId]
    );
    const group = rows[0];
    if (!group) throw new AppError(404, 'Group booking not found');

    const releasedRooms = await releaseGroupBlocksInTx(client, hotelId, id);
    await client.query(`UPDATE group_bookings SET status = 'released' WHERE id = $1`, [id]);
    const full = await getGroupBookingById(hotelId, id, client);
    return { group: full, releasedRooms };
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor?.id ?? null,
    action: 'group_booking.release',
    entity: 'group_booking',
    entityId: id,
    hotelId,
    meta: { releasedRooms: result.releasedRooms },
  });
  return result;
}

export async function deleteGroupBooking(hotelId, id, actor) {
  await tx(async (client) => {
    const { rows } = await client.query(
      `SELECT id FROM group_bookings WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [id, hotelId]
    );
    if (rows.length === 0) throw new AppError(404, 'Group booking not found');

    const { rowCount: resCount } = await client.query(
      `SELECT 1 FROM reservations WHERE group_id = $1 LIMIT 1`,
      [id]
    );
    if (resCount > 0) {
      throw new AppError(409, 'Cannot delete group booking with existing reservations');
    }

    await releaseGroupBlocksInTx(client, hotelId, id);
    await client.query(`DELETE FROM group_bookings WHERE id = $1`, [id]);
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'group_booking.delete',
    entity: 'group_booking',
    entityId: id,
    hotelId,
  });
}

export async function releaseExpiredGroupBlocks(hotelId = null, { now = new Date() } = {}) {
  const { rows: hotels } = await query(
    `SELECT id, timezone FROM hotels WHERE deleted_at IS NULL AND ($1::uuid IS NULL OR id = $1::uuid)`,
    [hotelId]
  );

  let releasedGroups = 0;
  let releasedRooms = 0;

  for (const hotel of hotels) {
    const today = getHotelLocalDate(hotel.timezone, now);
    const { rows: expiredGroups } = await query(
      `SELECT id FROM group_bookings
       WHERE hotel_id = $1
         AND status IN ('tentative', 'definite')
         AND cutoff_date < $2::date`,
      [hotel.id, today]
    );

    for (const grp of expiredGroups) {
      const res = await releaseGroupBooking(hotel.id, grp.id, null);
      releasedGroups += 1;
      releasedRooms += res.releasedRooms;
    }
  }

  return { releasedGroups, releasedRooms };
}
