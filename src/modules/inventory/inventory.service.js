import { query, tx } from '../../database/db.js';
import { invalidateHotelCache } from '../../common/cache.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';
import { getStayDates } from '../../common/dates.js';

async function ensureHotelExists(executor, hotelId) {
  const { rowCount } = await executor.query(
    `SELECT 1 FROM hotels WHERE id = $1 AND deleted_at IS NULL`,
    [hotelId]
  );
  if (rowCount === 0) {
    throw new AppError(404, 'Hotel not found');
  }
}

export async function listInventory(hotelId, { from, to, roomTypeId }) {
  await ensureHotelExists({ query }, hotelId);

  const params = [hotelId, from, to];
  let rtClause = '';
  if (roomTypeId) {
    params.push(roomTypeId);
    rtClause = `AND ri.room_type_id = $4`;
  }

  const { rows } = await query(
    `SELECT ri.hotel_id, ri.room_type_id, rt.code AS room_type_code, rt.name AS room_type_name,
            ri.stay_date::text AS stay_date,
            ri.total_rooms, ri.out_of_order, ri.overbooking_allowance,
            ri.sold, ri.held, ri.group_blocked, ri.stop_sell,
            (ri.total_rooms - ri.out_of_order + ri.overbooking_allowance
             - ri.sold - ri.held - ri.group_blocked)::int AS available_to_sell
     FROM room_inventory ri
     JOIN room_types rt ON rt.id = ri.room_type_id
     WHERE ri.hotel_id = $1
       AND ri.stay_date BETWEEN $2::date AND $3::date
       ${rtClause}
     ORDER BY ri.stay_date ASC, rt.sort_order ASC, rt.name ASC`,
    params
  );

  return rows;
}

export async function generateInventory(hotelId, { from, to, roomTypeIds }, actor = null) {
  const result = await tx(async (client) => {
    await ensureHotelExists(client, hotelId);

    const filterIds = roomTypeIds && roomTypeIds.length > 0 ? [...new Set(roomTypeIds)] : null;
    if (filterIds) {
      const { rows } = await client.query(
        `SELECT id FROM room_types
         WHERE id = ANY($1::uuid[]) AND hotel_id = $2 AND deleted_at IS NULL`,
        [filterIds, hotelId]
      );
      if (rows.length !== filterIds.length) {
        throw new AppError(400, 'One or more room types do not belong to this hotel');
      }
    }

    const inserted = await client.query(
      `WITH target_types AS (
         SELECT rt.id AS room_type_id,
                COUNT(r.id)::smallint AS room_count
         FROM room_types rt
         LEFT JOIN rooms r
           ON r.room_type_id = rt.id
          AND r.hotel_id = $1
          AND r.deleted_at IS NULL
          AND r.status = 'active'
         WHERE rt.hotel_id = $1
           AND rt.deleted_at IS NULL
           AND rt.is_active = TRUE
           AND ($4::uuid[] IS NULL OR rt.id = ANY($4::uuid[]))
         GROUP BY rt.id
       )
       INSERT INTO room_inventory (hotel_id, room_type_id, stay_date, total_rooms)
       SELECT $1, tt.room_type_id, d::date, tt.room_count
       FROM target_types tt
       CROSS JOIN generate_series($2::date, $3::date, INTERVAL '1 day') AS d
       ON CONFLICT (room_type_id, stay_date) DO NOTHING`,
      [hotelId, from, to, filterIds]
    );

    return { inserted: inserted.rowCount };
  });

  invalidateHotelCache(hotelId);
  if (actor) {
    await writeAuditLog({
      actorId: actor.id,
      action: 'inventory.generate',
      entity: 'room_inventory',
      hotelId,
      meta: { from, to, roomTypeIds: roomTypeIds ?? 'all', inserted: result.inserted },
    });
  }

  return result;
}

export async function bulkUpdateInventory(hotelId, data, actor) {
  const uniqueIds = [...new Set(data.roomTypeIds)];

  const updatedRows = await tx(async (client) => {
    await ensureHotelExists(client, hotelId);

    const { rows: rtRows } = await client.query(
      `SELECT id FROM room_types
       WHERE id = ANY($1::uuid[]) AND hotel_id = $2 AND deleted_at IS NULL`,
      [uniqueIds, hotelId]
    );
    if (rtRows.length !== uniqueIds.length) {
      throw new AppError(400, 'One or more room types do not belong to this hotel');
    }

    const { rows: locked } = await client.query(
      `SELECT room_type_id, stay_date::text AS stay_date,
              total_rooms, out_of_order, overbooking_allowance,
              sold, held, group_blocked, stop_sell
       FROM room_inventory
       WHERE hotel_id = $1
         AND room_type_id = ANY($2::uuid[])
         AND stay_date BETWEEN $3::date AND $4::date
       ORDER BY stay_date ASC, room_type_id ASC
       FOR UPDATE`,
      [hotelId, uniqueIds, data.from, data.to]
    );

    if (locked.length === 0) {
      throw new AppError(404, 'No inventory rows found for the specified range');
    }

    for (const row of locked) {
      const nextTotal = data.total_rooms ?? row.total_rooms;
      const nextOoo = data.out_of_order ?? row.out_of_order;
      const nextOb = data.overbooking_allowance ?? row.overbooking_allowance;
      const physicalAvailable = nextTotal - nextOoo;

      if (physicalAvailable < row.sold) {
        throw new AppError(
          409,
          `Cannot reduce sellable rooms below sold count (${row.sold}) on ${row.stay_date}`
        );
      }

      const netAvailable = physicalAvailable + nextOb - row.sold - row.held - row.group_blocked;
      if (netAvailable < 0) {
        throw new AppError(
          409,
          `Update would make available rooms negative (${netAvailable}) on ${row.stay_date}`
        );
      }
    }

    const { rows: updated } = await client.query(
      `UPDATE room_inventory
       SET total_rooms = COALESCE($5::smallint, total_rooms),
           out_of_order = COALESCE($6::smallint, out_of_order),
           overbooking_allowance = COALESCE($7::smallint, overbooking_allowance),
           stop_sell = COALESCE($8::boolean, stop_sell)
       WHERE hotel_id = $1
         AND room_type_id = ANY($2::uuid[])
         AND stay_date BETWEEN $3::date AND $4::date
       RETURNING hotel_id, room_type_id, stay_date::text AS stay_date,
                 total_rooms, out_of_order, overbooking_allowance,
                 sold, held, group_blocked, stop_sell`,
      [
        hotelId,
        uniqueIds,
        data.from,
        data.to,
        data.total_rooms ?? null,
        data.out_of_order ?? null,
        data.overbooking_allowance ?? null,
        data.stop_sell ?? null,
      ]
    );

    return updated;
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'inventory.bulk_update',
    entity: 'room_inventory',
    hotelId,
    meta: {
      from: data.from,
      to: data.to,
      roomTypeIds: uniqueIds,
      changes: {
        total_rooms: data.total_rooms,
        out_of_order: data.out_of_order,
        overbooking_allowance: data.overbooking_allowance,
        stop_sell: data.stop_sell,
      },
      rowsUpdated: updatedRows.length,
    },
  });

  return updatedRows;
}

// Atomic conditional inventory take ordered ascending by stay_date to prevent deadlocks.
export async function takeInventory(
  client,
  hotelId,
  roomTypeId,
  checkIn,
  checkOut,
  qty = 1,
  { allowStopSell = false } = {}
) {
  const nights = getStayDates(checkIn, checkOut);
  for (const stayDate of nights) {
    const res = await client.query(
      `UPDATE room_inventory
       SET sold = sold + $4
       WHERE hotel_id = $1
         AND room_type_id = $2
         AND stay_date = $3::date
         AND ($5::boolean OR stop_sell = FALSE)
         AND (total_rooms - out_of_order + overbooking_allowance - sold - held - group_blocked) >= $4
       RETURNING stay_date::text`,
      [hotelId, roomTypeId, stayDate, qty, allowStopSell]
    );

    if (res.rowCount === 0) {
      throw new AppError(409, `Sold out for room type on ${stayDate}`);
    }
  }
}

export async function releaseInventory(client, hotelId, roomTypeId, checkIn, checkOut, qty = 1) {
  const nights = getStayDates(checkIn, checkOut);
  for (const stayDate of nights) {
    await client.query(
      `UPDATE room_inventory
       SET sold = GREATEST(0, sold - $4)
       WHERE hotel_id = $1
         AND room_type_id = $2
         AND stay_date = $3::date`,
      [hotelId, roomTypeId, stayDate, qty]
    );
  }
}

export async function holdInventory(client, hotelId, roomTypeId, checkIn, checkOut, qty = 1) {
  const nights = getStayDates(checkIn, checkOut);
  for (const stayDate of nights) {
    const res = await client.query(
      `UPDATE room_inventory
       SET held = held + $4
       WHERE hotel_id = $1
         AND room_type_id = $2
         AND stay_date = $3::date
         AND stop_sell = FALSE
         AND (total_rooms - out_of_order + overbooking_allowance - sold - held - group_blocked) >= $4
       RETURNING stay_date::text`,
      [hotelId, roomTypeId, stayDate, qty]
    );

    if (res.rowCount === 0) {
      throw new AppError(409, `Insufficient availability to hold on ${stayDate}`);
    }
  }
}

export async function releaseHeldInventory(client, hotelId, roomTypeId, checkIn, checkOut, qty = 1) {
  const nights = getStayDates(checkIn, checkOut);
  for (const stayDate of nights) {
    await client.query(
      `UPDATE room_inventory
       SET held = GREATEST(0, held - $4)
       WHERE hotel_id = $1
         AND room_type_id = $2
         AND stay_date = $3::date`,
      [hotelId, roomTypeId, stayDate, qty]
    );
  }
}
