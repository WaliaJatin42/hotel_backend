import { query, tx } from '../../database/db.js';
import { invalidateHotelCache } from '../../common/cache.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';

function mapUniqueError(err, message) {
  if (err?.code === '23505') {
    throw new AppError(409, message);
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

async function ensureBuildingInHotel(executor, buildingId, hotelId) {
  const { rowCount } = await executor.query(
    `SELECT 1 FROM buildings WHERE id = $1 AND hotel_id = $2`,
    [buildingId, hotelId]
  );
  if (rowCount === 0) {
    throw new AppError(400, 'Building does not belong to this hotel');
  }
}

export async function listBuildings(hotelId) {
  await ensureHotelExists({ query }, hotelId);
  const { rows } = await query(
    `SELECT id, hotel_id, name, code
     FROM buildings
     WHERE hotel_id = $1
     ORDER BY code`,
    [hotelId]
  );
  return rows;
}

export async function createBuilding(hotelId, data, actor) {
  await ensureHotelExists({ query }, hotelId);
  let building;
  try {
    const { rows } = await query(
      `INSERT INTO buildings (hotel_id, name, code)
       VALUES ($1, $2, $3)
       RETURNING id, hotel_id, name, code`,
      [hotelId, data.name, data.code]
    );
    building = rows[0];
  } catch (err) {
    mapUniqueError(err, 'Building code already exists for this hotel');
  }

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'building.create',
    entity: 'building',
    entityId: building.id,
    hotelId,
    meta: { name: building.name, code: building.code },
  });
  return building;
}

export async function updateBuilding(hotelId, id, data, actor) {
  let updated;
  try {
    updated = await tx(async (client) => {
      const { rows: existingRows } = await client.query(
        `SELECT id, name, code
         FROM buildings
         WHERE id = $1 AND hotel_id = $2
         FOR UPDATE`,
        [id, hotelId]
      );
      const existing = existingRows[0];
      if (!existing) {
        throw new AppError(404, 'Building not found');
      }

      const { rows } = await client.query(
        `UPDATE buildings
         SET name = $3, code = $4
         WHERE id = $1 AND hotel_id = $2
         RETURNING id, hotel_id, name, code`,
        [id, hotelId, data.name ?? existing.name, data.code ?? existing.code]
      );
      return rows[0];
    });
  } catch (err) {
    mapUniqueError(err, 'Building code already exists for this hotel');
  }

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'building.update',
    entity: 'building',
    entityId: id,
    hotelId,
    meta: { updatedFields: Object.keys(data) },
  });
  return updated;
}

export async function deleteBuilding(hotelId, id, actor) {
  const { rows } = await query(
    `DELETE FROM buildings
     WHERE id = $1 AND hotel_id = $2
     RETURNING id, name, code`,
    [id, hotelId]
  );
  const deleted = rows[0];
  if (!deleted) {
    throw new AppError(404, 'Building not found');
  }

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'building.delete',
    entity: 'building',
    entityId: id,
    hotelId,
    meta: { name: deleted.name, code: deleted.code },
  });
}

export async function listFloors(hotelId) {
  await ensureHotelExists({ query }, hotelId);
  const { rows } = await query(
    `SELECT f.id, f.hotel_id, f.building_id, b.name AS building_name,
            f.floor_number, f.name
     FROM floors f
     LEFT JOIN buildings b ON b.id = f.building_id
     WHERE f.hotel_id = $1
     ORDER BY b.code NULLS FIRST, f.floor_number`,
    [hotelId]
  );
  return rows;
}

export async function createFloor(hotelId, data, actor) {
  let floor;
  try {
    floor = await tx(async (client) => {
      await ensureHotelExists(client, hotelId);
      const buildingId = data.building_id ?? null;
      if (buildingId) {
        await ensureBuildingInHotel(client, buildingId, hotelId);
      }

      const { rows } = await client.query(
        `INSERT INTO floors (hotel_id, building_id, floor_number, name)
         VALUES ($1, $2, $3, $4)
         RETURNING id, hotel_id, building_id, floor_number, name`,
        [hotelId, buildingId, data.floor_number, data.name ?? null]
      );
      return rows[0];
    });
  } catch (err) {
    mapUniqueError(err, 'Floor number already exists in this building/hotel');
  }

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'floor.create',
    entity: 'floor',
    entityId: floor.id,
    hotelId,
    meta: {
      building_id: floor.building_id,
      floor_number: floor.floor_number,
      name: floor.name,
    },
  });
  return floor;
}

export async function updateFloor(hotelId, id, data, actor) {
  let updated;
  try {
    updated = await tx(async (client) => {
      const { rows: existingRows } = await client.query(
        `SELECT id, building_id, floor_number, name
         FROM floors
         WHERE id = $1 AND hotel_id = $2
         FOR UPDATE`,
        [id, hotelId]
      );
      const existing = existingRows[0];
      if (!existing) {
        throw new AppError(404, 'Floor not found');
      }

      const nextBuildingId =
        data.building_id !== undefined ? data.building_id : existing.building_id;
      if (nextBuildingId) {
        await ensureBuildingInHotel(client, nextBuildingId, hotelId);
      }

      const nextFloorNumber = data.floor_number ?? existing.floor_number;
      const nextName = data.name !== undefined ? data.name : existing.name;

      const { rows } = await client.query(
        `UPDATE floors
         SET building_id = $3, floor_number = $4, name = $5
         WHERE id = $1 AND hotel_id = $2
         RETURNING id, hotel_id, building_id, floor_number, name`,
        [id, hotelId, nextBuildingId, nextFloorNumber, nextName]
      );
      return rows[0];
    });
  } catch (err) {
    mapUniqueError(err, 'Floor number already exists in this building/hotel');
  }

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'floor.update',
    entity: 'floor',
    entityId: id,
    hotelId,
    meta: { updatedFields: Object.keys(data) },
  });
  return updated;
}

export async function deleteFloor(hotelId, id, actor, { confirm = false } = {}) {
  const result = await tx(async (client) => {
    const { rows: existingRows } = await client.query(
      `SELECT id, building_id, floor_number, name
       FROM floors
       WHERE id = $1 AND hotel_id = $2
       FOR UPDATE`,
      [id, hotelId]
    );
    const existing = existingRows[0];
    if (!existing) {
      throw new AppError(404, 'Floor not found');
    }

    const { rows: roomCountRows } = await client.query(
      `SELECT COUNT(*)::int AS count
       FROM rooms
       WHERE floor_id = $1 AND hotel_id = $2 AND deleted_at IS NULL`,
      [id, hotelId]
    );
    const roomCount = roomCountRows[0].count;

    if (roomCount > 0 && !confirm) {
      throw new AppError(
        409,
        'Rooms still reference this floor; pass confirm=true to detach them'
      );
    }

    if (roomCount > 0) {
      await client.query(
        `UPDATE rooms SET floor_id = NULL, updated_at = NOW()
         WHERE floor_id = $1 AND hotel_id = $2`,
        [id, hotelId]
      );
    }

    await client.query(
      `DELETE FROM floors WHERE id = $1 AND hotel_id = $2`,
      [id, hotelId]
    );

    return { existing, detachedRooms: roomCount };
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'floor.delete',
    entity: 'floor',
    entityId: id,
    hotelId,
    meta: {
      floor_number: result.existing.floor_number,
      detachedRooms: result.detachedRooms,
    },
  });
}
