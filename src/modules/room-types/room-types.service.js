import { query, tx } from '../../database/db.js';
import { cache, invalidateHotelCache } from '../../common/cache.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';

function mapUniqueError(err) {
  if (err?.code === '23505') {
    throw new AppError(409, 'Room type code already exists for this hotel');
  }
  throw err;
}

function assertOccupancyValid({ base_occupancy, max_adults, max_children, max_occupancy }) {
  if (max_occupancy < base_occupancy) {
    throw new AppError(400, 'max_occupancy must be at least base_occupancy');
  }
  if (max_adults + max_children < max_occupancy) {
    throw new AppError(400, 'max_adults + max_children must be at least max_occupancy');
  }
}

function aggregateRoomTypeRows(rows) {
  const map = new Map();
  for (const row of rows) {
    let rt = map.get(row.id);
    if (!rt) {
      rt = {
        id: row.id,
        hotel_id: row.hotel_id,
        code: row.code,
        name: row.name,
        description: row.description,
        base_occupancy: row.base_occupancy,
        max_adults: row.max_adults,
        max_children: row.max_children,
        max_occupancy: row.max_occupancy,
        bed_config: row.bed_config,
        size_sqm: row.size_sqm,
        smoking_allowed: row.smoking_allowed,
        sort_order: row.sort_order,
        is_active: row.is_active,
        created_at: row.created_at,
        updated_at: row.updated_at,
        amenities: [],
      };
      map.set(row.id, rt);
    }

    if (row.amenity_id) {
      rt.amenities.push({
        id: row.amenity_id,
        key: row.amenity_key,
        name: row.amenity_name,
        category: row.amenity_category,
        icon: row.amenity_icon,
      });
    }
  }
  return Array.from(map.values());
}

export async function listRoomTypes(hotelId) {
  const cacheKey = `hotel:${hotelId}:roomtypes`;
  const cached = cache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const { rowCount } = await query(
    `SELECT 1 FROM hotels WHERE id = $1 AND deleted_at IS NULL`,
    [hotelId]
  );
  if (rowCount === 0) {
    throw new AppError(404, 'Hotel not found');
  }

  const { rows } = await query(
    `SELECT rt.id, rt.hotel_id, rt.code, rt.name, rt.description,
            rt.base_occupancy, rt.max_adults, rt.max_children, rt.max_occupancy,
            rt.bed_config, rt.size_sqm, rt.smoking_allowed, rt.sort_order,
            rt.is_active, rt.created_at, rt.updated_at,
            a.id AS amenity_id, a.key AS amenity_key, a.name AS amenity_name,
            a.category AS amenity_category, a.icon AS amenity_icon
     FROM room_types rt
     LEFT JOIN room_type_amenities rta ON rta.room_type_id = rt.id
     LEFT JOIN amenities a ON a.id = rta.amenity_id
     WHERE rt.hotel_id = $1 AND rt.deleted_at IS NULL
     ORDER BY rt.sort_order, rt.name, a.name`,
    [hotelId]
  );

  const result = aggregateRoomTypeRows(rows);
  cache.set(cacheKey, result);
  return result;
}

export async function getRoomTypeById(hotelId, id) {
  const { rows } = await query(
    `SELECT rt.id, rt.hotel_id, rt.code, rt.name, rt.description,
            rt.base_occupancy, rt.max_adults, rt.max_children, rt.max_occupancy,
            rt.bed_config, rt.size_sqm, rt.smoking_allowed, rt.sort_order,
            rt.is_active, rt.created_at, rt.updated_at,
            a.id AS amenity_id, a.key AS amenity_key, a.name AS amenity_name,
            a.category AS amenity_category, a.icon AS amenity_icon
     FROM room_types rt
     LEFT JOIN room_type_amenities rta ON rta.room_type_id = rt.id
     LEFT JOIN amenities a ON a.id = rta.amenity_id
     WHERE rt.id = $1 AND rt.hotel_id = $2 AND rt.deleted_at IS NULL
     ORDER BY a.name`,
    [id, hotelId]
  );

  const list = aggregateRoomTypeRows(rows);
  if (list.length === 0) {
    throw new AppError(404, 'Room type not found');
  }
  return list[0];
}

export async function createRoomType(hotelId, data, actor) {
  assertOccupancyValid(data);

  let roomType;
  try {
    roomType = await tx(async (client) => {
      const { rowCount } = await client.query(
        `SELECT 1 FROM hotels WHERE id = $1 AND deleted_at IS NULL`,
        [hotelId]
      );
      if (rowCount === 0) {
        throw new AppError(404, 'Hotel not found');
      }

      const { rows } = await client.query(
        `INSERT INTO room_types (
           hotel_id, code, name, description,
           base_occupancy, max_adults, max_children, max_occupancy,
           bed_config, size_sqm, smoking_allowed, sort_order, is_active
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         RETURNING id, hotel_id, code, name, description,
                   base_occupancy, max_adults, max_children, max_occupancy,
                   bed_config, size_sqm, smoking_allowed, sort_order,
                   is_active, created_at, updated_at`,
        [
          hotelId,
          data.code,
          data.name,
          data.description ?? null,
          data.base_occupancy,
          data.max_adults,
          data.max_children,
          data.max_occupancy,
          data.bed_config ?? null,
          data.size_sqm ?? null,
          data.smoking_allowed,
          data.sort_order,
          data.is_active,
        ]
      );
      return { ...rows[0], amenities: [] };
    });
  } catch (err) {
    mapUniqueError(err);
  }

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'room_type.create',
    entity: 'room_type',
    entityId: roomType.id,
    hotelId,
    meta: { code: roomType.code, name: roomType.name },
  });
  return roomType;
}

export async function updateRoomType(hotelId, id, data, actor) {
  let updated;
  try {
    updated = await tx(async (client) => {
      const { rows: existingRows } = await client.query(
        `SELECT *
         FROM room_types
         WHERE id = $1 AND hotel_id = $2 AND deleted_at IS NULL
         FOR UPDATE`,
        [id, hotelId]
      );
      const existing = existingRows[0];
      if (!existing) {
        throw new AppError(404, 'Room type not found');
      }

      const merged = {
        code: data.code ?? existing.code,
        name: data.name ?? existing.name,
        description: data.description !== undefined ? data.description : existing.description,
        base_occupancy: data.base_occupancy ?? existing.base_occupancy,
        max_adults: data.max_adults ?? existing.max_adults,
        max_children: data.max_children ?? existing.max_children,
        max_occupancy: data.max_occupancy ?? existing.max_occupancy,
        bed_config: data.bed_config !== undefined ? data.bed_config : existing.bed_config,
        size_sqm: data.size_sqm !== undefined ? data.size_sqm : existing.size_sqm,
        smoking_allowed: data.smoking_allowed ?? existing.smoking_allowed,
        sort_order: data.sort_order ?? existing.sort_order,
        is_active: data.is_active ?? existing.is_active,
      };

      assertOccupancyValid(merged);

      const { rows } = await client.query(
        `UPDATE room_types
         SET code = $3,
             name = $4,
             description = $5,
             base_occupancy = $6,
             max_adults = $7,
             max_children = $8,
             max_occupancy = $9,
             bed_config = $10,
             size_sqm = $11,
             smoking_allowed = $12,
             sort_order = $13,
             is_active = $14,
             updated_at = NOW()
         WHERE id = $1 AND hotel_id = $2
         RETURNING id, hotel_id, code, name, description,
                   base_occupancy, max_adults, max_children, max_occupancy,
                   bed_config, size_sqm, smoking_allowed, sort_order,
                   is_active, created_at, updated_at`,
        [
          id,
          hotelId,
          merged.code,
          merged.name,
          merged.description,
          merged.base_occupancy,
          merged.max_adults,
          merged.max_children,
          merged.max_occupancy,
          merged.bed_config,
          merged.size_sqm,
          merged.smoking_allowed,
          merged.sort_order,
          merged.is_active,
        ]
      );
      return rows[0];
    });
  } catch (err) {
    mapUniqueError(err);
  }

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'room_type.update',
    entity: 'room_type',
    entityId: id,
    hotelId,
    meta: { updatedFields: Object.keys(data) },
  });
  return updated;
}

export async function deleteRoomType(hotelId, id, actor) {
  const deleted = await tx(async (client) => {
    const { rows: existingRows } = await client.query(
      `SELECT id, code, name
       FROM room_types
       WHERE id = $1 AND hotel_id = $2 AND deleted_at IS NULL
       FOR UPDATE`,
      [id, hotelId]
    );
    const existing = existingRows[0];
    if (!existing) {
      throw new AppError(404, 'Room type not found');
    }

    const { rows: activeRooms } = await client.query(
      `SELECT COUNT(*)::int AS count
       FROM rooms
       WHERE room_type_id = $1 AND hotel_id = $2 AND deleted_at IS NULL AND status = 'active'`,
      [id, hotelId]
    );
    if (activeRooms[0].count > 0) {
      throw new AppError(409, 'Cannot delete room type while active rooms use it');
    }

    await client.query(
      `UPDATE room_types
       SET deleted_at = NOW(), is_active = FALSE, updated_at = NOW()
       WHERE id = $1 AND hotel_id = $2`,
      [id, hotelId]
    );
    return existing;
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'room_type.delete',
    entity: 'room_type',
    entityId: id,
    hotelId,
    meta: { code: deleted.code, name: deleted.name },
  });
}
