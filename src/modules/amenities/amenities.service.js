import { query, tx } from '../../database/db.js';
import { cache, invalidateHotelCache } from '../../common/cache.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';

function mapUniqueError(err) {
  if (err?.code === '23505') {
    throw new AppError(409, 'Amenity key already exists');
  }
  throw err;
}

export async function listAmenities({ category } = {}) {
  const params = [];
  let where = '';
  if (category) {
    params.push(category);
    where = 'WHERE category = $1';
  }

  const { rows } = await query(
    `SELECT id, key, name, category, icon
     FROM amenities
     ${where}
     ORDER BY category, name`,
    params
  );

  return rows;
}

export async function createAmenity(data, actor) {
  let amenity;
  try {
    const { rows } = await query(
      `INSERT INTO amenities (key, name, category, icon)
       VALUES ($1, $2, $3, $4)
       RETURNING id, key, name, category, icon`,
      [data.key, data.name, data.category, data.icon ?? null]
    );
    amenity = rows[0];
  } catch (err) {
    mapUniqueError(err);
  }

  await writeAuditLog({
    actorId: actor.id,
    action: 'amenity.create',
    entity: 'amenity',
    entityId: amenity.id,
    meta: { key: amenity.key, name: amenity.name, category: amenity.category },
  });

  return amenity;
}

export async function updateAmenity(id, data, actor) {
  const updated = await tx(async (client) => {
    const { rows: existingRows } = await client.query(
      `SELECT id, key, name, category, icon
       FROM amenities
       WHERE id = $1
       FOR UPDATE`,
      [id]
    );

    const existing = existingRows[0];
    if (!existing) {
      throw new AppError(404, 'Amenity not found');
    }

    const nextCategory = data.category ?? existing.category;
    if (nextCategory !== existing.category) {
      const hotelLinks = await client.query(
        `SELECT 1 FROM hotel_amenities WHERE amenity_id = $1 LIMIT 1`,
        [id]
      );
      const roomTypeLinks = await client.query(
        `SELECT 1 FROM room_type_amenities WHERE amenity_id = $1 LIMIT 1`,
        [id]
      );
      if (hotelLinks.rowCount > 0 || roomTypeLinks.rowCount > 0) {
        throw new AppError(409, 'Cannot change category while amenity is linked to hotels or room types');
      }
    }

    const nextName = data.name ?? existing.name;
    const nextIcon = data.icon !== undefined ? data.icon : existing.icon;

    const { rows } = await client.query(
      `UPDATE amenities
       SET name = $2, category = $3, icon = $4
       WHERE id = $1
       RETURNING id, key, name, category, icon`,
      [id, nextName, nextCategory, nextIcon]
    );

    return rows[0];
  });

  cache.deleteByPrefix('hotel:');
  await writeAuditLog({
    actorId: actor.id,
    action: 'amenity.update',
    entity: 'amenity',
    entityId: id,
    meta: { updatedFields: Object.keys(data) },
  });

  return updated;
}

export async function deleteAmenity(id, actor) {
  const { rows } = await query(
    `DELETE FROM amenities
     WHERE id = $1
     RETURNING id, key, name, category`,
    [id]
  );

  const deleted = rows[0];
  if (!deleted) {
    throw new AppError(404, 'Amenity not found');
  }

  cache.deleteByPrefix('hotel:');
  await writeAuditLog({
    actorId: actor.id,
    action: 'amenity.delete',
    entity: 'amenity',
    entityId: deleted.id,
    meta: { key: deleted.key, name: deleted.name, category: deleted.category },
  });
}

async function validateAmenitiesByCategory(client, amenityIds, expectedCategory) {
  if (amenityIds.length === 0) {
    return;
  }

  const { rows } = await client.query(
    `SELECT id, category
     FROM amenities
     WHERE id = ANY($1::uuid[])`,
    [amenityIds]
  );

  const found = new Map(rows.map((row) => [row.id, row.category]));
  const missing = amenityIds.filter((id) => !found.has(id));
  if (missing.length > 0) {
    throw new AppError(400, `Unknown amenity id(s): ${missing.join(', ')}`);
  }

  const wrongCategory = amenityIds.filter((id) => found.get(id) !== expectedCategory);
  if (wrongCategory.length > 0) {
    throw new AppError(
      400,
      `Amenity id(s) do not have category '${expectedCategory}': ${wrongCategory.join(', ')}`
    );
  }
}

export async function replaceHotelAmenities(hotelId, amenityIds, actor) {
  const uniqueIds = [...new Set(amenityIds)];

  const saved = await tx(async (client) => {
    const { rows: hotelCheck } = await client.query(
      `SELECT id FROM hotels WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
      [hotelId]
    );
    if (hotelCheck.length === 0) {
      throw new AppError(404, 'Hotel not found');
    }

    await validateAmenitiesByCategory(client, uniqueIds, 'hotel');

    await client.query(`DELETE FROM hotel_amenities WHERE hotel_id = $1`, [hotelId]);

    if (uniqueIds.length > 0) {
      await client.query(
        `INSERT INTO hotel_amenities (hotel_id, amenity_id)
         SELECT $1, unnest($2::uuid[])`,
        [hotelId, uniqueIds]
      );
    }

    const { rows } = await client.query(
      `SELECT a.id, a.key, a.name, a.category, a.icon
       FROM hotel_amenities ha
       JOIN amenities a ON a.id = ha.amenity_id
       WHERE ha.hotel_id = $1
       ORDER BY a.name`,
      [hotelId]
    );

    return rows;
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'hotel.replace_amenities',
    entity: 'hotel',
    entityId: hotelId,
    hotelId,
    meta: { amenityIds: uniqueIds },
  });

  return saved;
}

export async function replaceRoomTypeAmenities(hotelId, roomTypeId, amenityIds, actor) {
  const uniqueIds = [...new Set(amenityIds)];

  const saved = await tx(async (client) => {
    const { rows: rtCheck } = await client.query(
      `SELECT id FROM room_types
       WHERE id = $1 AND hotel_id = $2 AND deleted_at IS NULL
       FOR UPDATE`,
      [roomTypeId, hotelId]
    );
    if (rtCheck.length === 0) {
      throw new AppError(404, 'Room type not found');
    }

    await validateAmenitiesByCategory(client, uniqueIds, 'room');

    await client.query(`DELETE FROM room_type_amenities WHERE room_type_id = $1`, [roomTypeId]);

    if (uniqueIds.length > 0) {
      await client.query(
        `INSERT INTO room_type_amenities (room_type_id, amenity_id)
         SELECT $1, unnest($2::uuid[])`,
        [roomTypeId, uniqueIds]
      );
    }

    const { rows } = await client.query(
      `SELECT a.id, a.key, a.name, a.category, a.icon
       FROM room_type_amenities rta
       JOIN amenities a ON a.id = rta.amenity_id
       WHERE rta.room_type_id = $1
       ORDER BY a.name`,
      [roomTypeId]
    );

    return rows;
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'room_type.replace_amenities',
    entity: 'room_type',
    entityId: roomTypeId,
    hotelId,
    meta: { amenityIds: uniqueIds },
  });

  return saved;
}
