import { query, tx } from '../../database/db.js';
import { cache, invalidateHotelCache } from '../../common/cache.js';
import { getAccessibleHotelIds } from '../../common/hotel-access.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';
import {
  decodeCursor,
  encodeCursor,
  escapeLike,
} from '../../common/validation.js';

const PAGE_SIZE = 50;

const HOTEL_COLUMNS = `
  id, name, code, legal_name, description, star_rating,
  address_line1, address_line2, city, state, country_code, postal_code,
  latitude, longitude, phone, email, website, tax_registration_no,
  timezone, currency_code, check_in_time, check_out_time, status,
  created_at, updated_at
`;

const UPDATABLE_HOTEL_FIELDS = [
  'name',
  'legal_name',
  'description',
  'star_rating',
  'address_line1',
  'address_line2',
  'city',
  'state',
  'country_code',
  'postal_code',
  'latitude',
  'longitude',
  'phone',
  'email',
  'website',
  'tax_registration_no',
  'timezone',
  'currency_code',
  'check_in_time',
  'check_out_time',
  'status',
];

function mapUniqueError(err) {
  if (err?.code === '23505') {
    throw new AppError(409, 'Hotel code already exists');
  }
  throw err;
}

export async function listHotels(actor, { cursor, search, status } = {}) {
  const access = await getAccessibleHotelIds(actor, 'hotel.read');
  if (!access.all && access.hotelIds.length === 0) {
    throw new AppError(403, 'Forbidden');
  }

  const conditions = ['deleted_at IS NULL'];
  const params = [];

  if (!access.all) {
    params.push(access.hotelIds);
    conditions.push(`id = ANY($${params.length}::uuid[])`);
  }

  if (status) {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }

  if (search) {
    params.push(`%${escapeLike(search)}%`);
    const idx = params.length;
    conditions.push(
      `(name ILIKE $${idx} ESCAPE '\\' OR code ILIKE $${idx} ESCAPE '\\' OR city ILIKE $${idx} ESCAPE '\\')`
    );
  }

  if (cursor) {
    const decoded = decodeCursor(cursor);
    if (typeof decoded.v !== 'string' || Number.isNaN(Date.parse(decoded.v))) {
      throw new AppError(400, 'Invalid cursor');
    }
    params.push(decoded.v, decoded.id);
    conditions.push(
      `(created_at, id) > ($${params.length - 1}::timestamptz, $${params.length}::uuid)`
    );
  }

  params.push(PAGE_SIZE + 1);
  const { rows } = await query(
    `SELECT ${HOTEL_COLUMNS}, created_at::text AS _cursor_ts
     FROM hotels
     WHERE ${conditions.join(' AND ')}
     ORDER BY created_at ASC, id ASC
     LIMIT $${params.length}`,
    params
  );

  const hasMore = rows.length > PAGE_SIZE;
  const pageRows = hasMore ? rows.slice(0, PAGE_SIZE) : rows;
  const lastRow = pageRows[pageRows.length - 1];

  return {
    data: pageRows.map(({ _cursor_ts, ...hotel }) => hotel),
    nextCursor: hasMore && lastRow ? encodeCursor(lastRow._cursor_ts, lastRow.id) : null,
  };
}

export async function getHotelById(hotelId) {
  const cacheKey = `hotel:${hotelId}:details`;
  const cached = cache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const { rows } = await query(
    `SELECT ${HOTEL_COLUMNS}
     FROM hotels
     WHERE id = $1 AND deleted_at IS NULL`,
    [hotelId]
  );

  const hotel = rows[0];
  if (!hotel) {
    throw new AppError(404, 'Hotel not found');
  }

  const [amenitiesRes, imagesRes] = await Promise.all([
    query(
      `SELECT a.id, a.key, a.name, a.category, a.icon
       FROM hotel_amenities ha
       JOIN amenities a ON a.id = ha.amenity_id
       WHERE ha.hotel_id = $1
       ORDER BY a.name`,
      [hotelId]
    ),
    query(
      `SELECT id, room_type_id, url, caption, sort_order
       FROM property_images
       WHERE hotel_id = $1 AND room_type_id IS NULL
       ORDER BY sort_order, id`,
      [hotelId]
    ),
  ]);

  const result = {
    ...hotel,
    amenities: amenitiesRes.rows,
    images: imagesRes.rows,
  };

  cache.set(cacheKey, result);
  return result;
}

export async function createHotel(data, actor) {
  let hotel;
  try {
    hotel = await tx(async (client) => {
      const { rows } = await client.query(
        `INSERT INTO hotels (
           name, code, legal_name, description, star_rating,
           address_line1, address_line2, city, state, country_code, postal_code,
           latitude, longitude, phone, email, website, tax_registration_no,
           timezone, currency_code, check_in_time, check_out_time, status
         )
         VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9, $10, $11,
           $12, $13, $14, $15, $16, $17,
           $18, $19, $20, $21, $22
         )
         RETURNING ${HOTEL_COLUMNS}`,
        [
          data.name,
          data.code,
          data.legal_name ?? null,
          data.description ?? null,
          data.star_rating ?? null,
          data.address_line1 ?? null,
          data.address_line2 ?? null,
          data.city ?? null,
          data.state ?? null,
          data.country_code ?? null,
          data.postal_code ?? null,
          data.latitude ?? null,
          data.longitude ?? null,
          data.phone ?? null,
          data.email ?? null,
          data.website ?? null,
          data.tax_registration_no ?? null,
          data.timezone,
          data.currency_code,
          data.check_in_time,
          data.check_out_time,
          data.status,
        ]
      );
      return rows[0];
    });
  } catch (err) {
    mapUniqueError(err);
  }

  await writeAuditLog({
    actorId: actor.id,
    action: 'hotel.create',
    entity: 'hotel',
    entityId: hotel.id,
    hotelId: hotel.id,
    meta: { name: hotel.name, code: hotel.code, status: hotel.status },
  });

  return hotel;
}

export async function updateHotel(hotelId, data, actor) {
  const assignments = [];
  const params = [hotelId];

  for (const field of UPDATABLE_HOTEL_FIELDS) {
    if (data[field] !== undefined) {
      params.push(data[field]);
      assignments.push(`${field} = $${params.length}`);
    }
  }
  assignments.push('updated_at = NOW()');

  const { rows } = await query(
    `UPDATE hotels
     SET ${assignments.join(', ')}
     WHERE id = $1 AND deleted_at IS NULL
     RETURNING ${HOTEL_COLUMNS}`,
    params
  );

  const hotel = rows[0];
  if (!hotel) {
    throw new AppError(404, 'Hotel not found');
  }

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'hotel.update',
    entity: 'hotel',
    entityId: hotelId,
    hotelId,
    meta: { updatedFields: Object.keys(data) },
  });

  return hotel;
}

export async function deleteHotel(hotelId, actor, { force = false } = {}) {
  const allowForce = force && actor.isSuperAdmin;

  const deleted = await tx(async (client) => {
    const { rows: existingRows } = await client.query(
      `SELECT id, name, code
       FROM hotels
       WHERE id = $1 AND deleted_at IS NULL
       FOR UPDATE`,
      [hotelId]
    );

    const existing = existingRows[0];
    if (!existing) {
      throw new AppError(404, 'Hotel not found');
    }

    if (!allowForce) {
      const { rows: activeRooms } = await client.query(
        `SELECT COUNT(*)::int AS count
         FROM rooms
         WHERE hotel_id = $1 AND deleted_at IS NULL AND status = 'active'`,
        [hotelId]
      );
      if (activeRooms[0].count > 0) {
        throw new AppError(409, 'Cannot delete hotel while it has active rooms');
      }

      const { rows: staffRoles } = await client.query(
        `SELECT COUNT(*)::int AS count
         FROM user_roles
         WHERE hotel_id = $1`,
        [hotelId]
      );
      if (staffRoles[0].count > 0) {
        throw new AppError(409, 'Cannot delete hotel while it has staff role assignments');
      }
    }

    await client.query(
      `UPDATE hotels
       SET deleted_at = NOW(), status = 'inactive', updated_at = NOW()
       WHERE id = $1`,
      [hotelId]
    );

    return existing;
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'hotel.delete',
    entity: 'hotel',
    entityId: hotelId,
    hotelId,
    meta: { name: deleted.name, code: deleted.code, forced: allowForce },
  });
}

export async function listHotelImages(hotelId, roomTypeId = null) {
  const { rows: hotelCheck } = await query(
    `SELECT id FROM hotels WHERE id = $1 AND deleted_at IS NULL`,
    [hotelId]
  );
  if (hotelCheck.length === 0) {
    throw new AppError(404, 'Hotel not found');
  }

  const params = [hotelId];
  let roomTypeClause = '';
  if (roomTypeId) {
    params.push(roomTypeId);
    roomTypeClause = `AND room_type_id = $2`;
  }

  const { rows } = await query(
    `SELECT id, hotel_id, room_type_id, url, caption, sort_order
     FROM property_images
     WHERE hotel_id = $1 ${roomTypeClause}
     ORDER BY room_type_id NULLS FIRST, sort_order, id`,
    params
  );

  return rows;
}

export async function addHotelImage(hotelId, data, actor) {
  const roomTypeId = data.room_type_id ?? null;

  const image = await tx(async (client) => {
    const { rows: hotelCheck } = await client.query(
      `SELECT id FROM hotels WHERE id = $1 AND deleted_at IS NULL`,
      [hotelId]
    );
    if (hotelCheck.length === 0) {
      throw new AppError(404, 'Hotel not found');
    }

    if (roomTypeId) {
      const { rows: rtCheck } = await client.query(
        `SELECT id FROM room_types
         WHERE id = $1 AND hotel_id = $2 AND deleted_at IS NULL`,
        [roomTypeId, hotelId]
      );
      if (rtCheck.length === 0) {
        throw new AppError(400, 'Room type does not belong to this hotel');
      }
    }

    const { rows } = await client.query(
      `INSERT INTO property_images (hotel_id, room_type_id, url, caption, sort_order)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, hotel_id, room_type_id, url, caption, sort_order`,
      [hotelId, roomTypeId, data.url, data.caption ?? null, data.sort_order]
    );

    return rows[0];
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'property_image.create',
    entity: 'property_image',
    entityId: image.id,
    hotelId,
    meta: { room_type_id: image.room_type_id, url: image.url },
  });

  return image;
}

export async function deleteHotelImage(hotelId, imageId, actor) {
  const { rows } = await query(
    `DELETE FROM property_images
     WHERE id = $1 AND hotel_id = $2
     RETURNING id, room_type_id, url`,
    [imageId, hotelId]
  );

  const deleted = rows[0];
  if (!deleted) {
    throw new AppError(404, 'Image not found');
  }

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'property_image.delete',
    entity: 'property_image',
    entityId: deleted.id,
    hotelId,
    meta: { room_type_id: deleted.room_type_id, url: deleted.url },
  });
}
