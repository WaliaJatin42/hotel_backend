import { query, tx } from '../../database/db.js';
import { invalidateHotelCache } from '../../common/cache.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';
import { decodeCursor, encodeCursor } from '../../common/validation.js';

const PAGE_SIZE = 50;

function mapUniqueError(err) {
  if (err?.code === '23505') {
    throw new AppError(409, 'Room number already exists in this hotel');
  }
  throw err;
}

async function ensureHotelExists(executor, hotelId) {
  const { rowCount } = await executor.query(
    `SELECT 1 FROM hotels WHERE id = $1 AND deleted_at IS NULL`,
    [hotelId]
  );
  if (rowCount === 0) {
    throw new AppError(404, 'Hotel not found');
  }
}

async function ensureRoomTypeInHotel(executor, roomTypeId, hotelId) {
  const { rowCount } = await executor.query(
    `SELECT 1 FROM room_types
     WHERE id = $1 AND hotel_id = $2 AND deleted_at IS NULL`,
    [roomTypeId, hotelId]
  );
  if (rowCount === 0) {
    throw new AppError(400, 'Room type does not belong to this hotel');
  }
}

async function ensureFloorInHotel(executor, floorId, hotelId) {
  const { rowCount } = await executor.query(
    `SELECT 1 FROM floors WHERE id = $1 AND hotel_id = $2`,
    [floorId, hotelId]
  );
  if (rowCount === 0) {
    throw new AppError(400, 'Floor does not belong to this hotel');
  }
}

// Placeholder hook for the future Reservations module.
// When bookings exist, query upcoming reservations for this room and block or warn.
async function checkFutureBookingsForRoom(_client, _hotelId, _roomId) {
  return { hasFutureBookings: false, warning: null };
}

export async function listRooms(hotelId, { cursor, room_type_id, floor_id, status } = {}) {
  await ensureHotelExists({ query }, hotelId);

  const conditions = ['r.hotel_id = $1', 'r.deleted_at IS NULL'];
  const params = [hotelId];

  if (room_type_id) {
    params.push(room_type_id);
    conditions.push(`r.room_type_id = $${params.length}`);
  }

  if (floor_id) {
    params.push(floor_id);
    conditions.push(`r.floor_id = $${params.length}`);
  }

  if (status) {
    params.push(status);
    conditions.push(`r.status = $${params.length}`);
  }

  if (cursor) {
    const decoded = decodeCursor(cursor);
    if (typeof decoded.v !== 'string') {
      throw new AppError(400, 'Invalid cursor');
    }
    params.push(decoded.v, decoded.id);
    conditions.push(
      `(r.room_number, r.id) > ($${params.length - 1}, $${params.length}::uuid)`
    );
  }

  params.push(PAGE_SIZE + 1);
  const { rows } = await query(
    `SELECT r.id, r.hotel_id, r.room_type_id, rt.name AS room_type_name, rt.code AS room_type_code,
            r.floor_id, f.floor_number, f.name AS floor_name,
            r.room_number, r.status, r.notes, r.created_at, r.updated_at
     FROM rooms r
     JOIN room_types rt ON rt.id = r.room_type_id
     LEFT JOIN floors f ON f.id = r.floor_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY r.room_number ASC, r.id ASC
     LIMIT $${params.length}`,
    params
  );

  const hasMore = rows.length > PAGE_SIZE;
  const pageRows = hasMore ? rows.slice(0, PAGE_SIZE) : rows;
  const lastRow = pageRows[pageRows.length - 1];

  return {
    data: pageRows,
    nextCursor: hasMore && lastRow ? encodeCursor(lastRow.room_number, lastRow.id) : null,
  };
}

export async function getRoomById(hotelId, id) {
  const { rows } = await query(
    `SELECT r.id, r.hotel_id, r.room_type_id, rt.name AS room_type_name, rt.code AS room_type_code,
            r.floor_id, f.floor_number, f.name AS floor_name,
            r.room_number, r.status, r.notes, r.created_at, r.updated_at
     FROM rooms r
     JOIN room_types rt ON rt.id = r.room_type_id
     LEFT JOIN floors f ON f.id = r.floor_id
     WHERE r.id = $1 AND r.hotel_id = $2 AND r.deleted_at IS NULL`,
    [id, hotelId]
  );

  const room = rows[0];
  if (!room) {
    throw new AppError(404, 'Room not found');
  }
  return room;
}

export async function createRoom(hotelId, data, actor) {
  let room;
  try {
    room = await tx(async (client) => {
      await ensureHotelExists(client, hotelId);
      await ensureRoomTypeInHotel(client, data.room_type_id, hotelId);

      const floorId = data.floor_id ?? null;
      if (floorId) {
        await ensureFloorInHotel(client, floorId, hotelId);
      }

      const { rows } = await client.query(
        `INSERT INTO rooms (hotel_id, room_type_id, floor_id, room_number, status, notes)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, hotel_id, room_type_id, floor_id, room_number, status, notes, created_at, updated_at`,
        [hotelId, data.room_type_id, floorId, data.room_number, data.status, data.notes ?? null]
      );
      return rows[0];
    });
  } catch (err) {
    mapUniqueError(err);
  }

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'room.create',
    entity: 'room',
    entityId: room.id,
    hotelId,
    meta: { room_number: room.room_number, room_type_id: room.room_type_id, status: room.status },
  });
  return room;
}

export async function bulkCreateRooms(hotelId, data, actor) {
  const roomNumbers = [];
  for (let n = data.start_number; n <= data.end_number; n += 1) {
    roomNumbers.push(`${data.prefix}${n}`);
  }
  const lowerNumbers = roomNumbers.map((num) => num.toLowerCase());

  let created;
  try {
    created = await tx(async (client) => {
      await ensureHotelExists(client, hotelId);
      await ensureRoomTypeInHotel(client, data.room_type_id, hotelId);

      const floorId = data.floor_id ?? null;
      if (floorId) {
        await ensureFloorInHotel(client, floorId, hotelId);
      }

      const { rows: existing } = await client.query(
        `SELECT room_number
         FROM rooms
         WHERE hotel_id = $1 AND deleted_at IS NULL AND lower(room_number) = ANY($2::text[])`,
        [hotelId, lowerNumbers]
      );
      if (existing.length > 0) {
        throw new AppError(
          409,
          `Room number(s) already exist: ${existing.map((r) => r.room_number).join(', ')}`
        );
      }

      const { rows } = await client.query(
        `INSERT INTO rooms (hotel_id, room_type_id, floor_id, room_number, status)
         SELECT $1, $2, $3, rn, $4
         FROM unnest($5::text[]) AS rn
         RETURNING id, hotel_id, room_type_id, floor_id, room_number, status, notes, created_at, updated_at`,
        [hotelId, data.room_type_id, floorId, data.status, roomNumbers]
      );

      return rows;
    });
  } catch (err) {
    mapUniqueError(err);
  }

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'room.bulk_create',
    entity: 'room',
    hotelId,
    meta: {
      count: created.length,
      room_type_id: data.room_type_id,
      floor_id: data.floor_id ?? null,
      prefix: data.prefix,
      start_number: data.start_number,
      end_number: data.end_number,
    },
  });
  return created;
}

export async function updateRoom(hotelId, id, data, actor) {
  let updated;
  try {
    updated = await tx(async (client) => {
      const { rows: existingRows } = await client.query(
        `SELECT id, room_type_id, floor_id, room_number, status, notes
         FROM rooms
         WHERE id = $1 AND hotel_id = $2 AND deleted_at IS NULL
         FOR UPDATE`,
        [id, hotelId]
      );
      const existing = existingRows[0];
      if (!existing) {
        throw new AppError(404, 'Room not found');
      }

      const nextRoomTypeId = data.room_type_id ?? existing.room_type_id;
      if (data.room_type_id !== undefined) {
        await ensureRoomTypeInHotel(client, nextRoomTypeId, hotelId);
      }

      const nextFloorId = data.floor_id !== undefined ? data.floor_id : existing.floor_id;
      if (data.floor_id !== undefined && nextFloorId !== null) {
        await ensureFloorInHotel(client, nextFloorId, hotelId);
      }

      const nextRoomNumber = data.room_number ?? existing.room_number;
      const nextNotes = data.notes !== undefined ? data.notes : existing.notes;

      const { rows } = await client.query(
        `UPDATE rooms
         SET room_type_id = $3,
             floor_id = $4,
             room_number = $5,
             notes = $6,
             updated_at = NOW()
         WHERE id = $1 AND hotel_id = $2
         RETURNING id, hotel_id, room_type_id, floor_id, room_number, status, notes, created_at, updated_at`,
        [id, hotelId, nextRoomTypeId, nextFloorId, nextRoomNumber, nextNotes]
      );
      return rows[0];
    });
  } catch (err) {
    mapUniqueError(err);
  }

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'room.update',
    entity: 'room',
    entityId: id,
    hotelId,
    meta: { updatedFields: Object.keys(data) },
  });
  return updated;
}

export async function updateRoomStatus(hotelId, id, data, actor) {
  const result = await tx(async (client) => {
    const { rows: existingRows } = await client.query(
      `SELECT id, room_number, status, notes
       FROM rooms
       WHERE id = $1 AND hotel_id = $2 AND deleted_at IS NULL
       FOR UPDATE`,
      [id, hotelId]
    );
    const existing = existingRows[0];
    if (!existing) {
      throw new AppError(404, 'Room not found');
    }

    let warning = null;
    if (data.status === 'out_of_service' || data.status === 'retired') {
      const check = await checkFutureBookingsForRoom(client, hotelId, id);
      warning = check.warning;
    }

    const nextNotes = data.notes !== undefined ? data.notes : existing.notes;

    const { rows } = await client.query(
      `UPDATE rooms
       SET status = $3, notes = $4, updated_at = NOW()
       WHERE id = $1 AND hotel_id = $2
       RETURNING id, hotel_id, room_type_id, floor_id, room_number, status, notes, created_at, updated_at`,
      [id, hotelId, data.status, nextNotes]
    );
    return { room: rows[0], previousStatus: existing.status, warning };
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'room.status_change',
    entity: 'room',
    entityId: id,
    hotelId,
    meta: {
      room_number: result.room.room_number,
      from: result.previousStatus,
      to: result.room.status,
    },
  });

  return result.warning ? { ...result.room, warning: result.warning } : result.room;
}

export async function deleteRoom(hotelId, id, actor) {
  const deleted = await tx(async (client) => {
    const { rows: existingRows } = await client.query(
      `SELECT id, room_number, status
       FROM rooms
       WHERE id = $1 AND hotel_id = $2 AND deleted_at IS NULL
       FOR UPDATE`,
      [id, hotelId]
    );
    const existing = existingRows[0];
    if (!existing) {
      throw new AppError(404, 'Room not found');
    }

    await checkFutureBookingsForRoom(client, hotelId, id);

    await client.query(
      `UPDATE rooms
       SET deleted_at = NOW(), status = 'retired', updated_at = NOW()
       WHERE id = $1 AND hotel_id = $2`,
      [id, hotelId]
    );
    return existing;
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'room.delete',
    entity: 'room',
    entityId: id,
    hotelId,
    meta: { room_number: deleted.room_number },
  });
}
