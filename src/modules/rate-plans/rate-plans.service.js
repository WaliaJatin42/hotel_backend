import { query, tx } from '../../database/db.js';
import { invalidateHotelCache } from '../../common/cache.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';

const RATE_PLAN_COLUMNS = `
  id, hotel_id, code, name, description, meal_plan,
  parent_rate_plan_id, derive_type, derive_value,
  cancellation_policy_id, is_refundable, min_los, max_los,
  advance_purchase_days, is_public,
  valid_from::text AS valid_from, valid_to::text AS valid_to,
  is_active, created_at, updated_at
`;

function mapUniqueError(err) {
  if (err?.code === '23505') {
    throw new AppError(409, 'Rate plan code already exists for this hotel');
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

async function assertNoDerivationLoop(client, hotelId, planId, parentId) {
  if (!parentId) return;
  if (planId && parentId === planId) {
    throw new AppError(400, 'A rate plan cannot derive from itself');
  }

  const visited = new Set(planId ? [planId] : []);
  let currentId = parentId;

  while (currentId) {
    if (visited.has(currentId)) {
      throw new AppError(400, 'Derived rate plans cannot form a loop');
    }
    visited.add(currentId);

    const { rows } = await client.query(
      `SELECT parent_rate_plan_id
       FROM rate_plans
       WHERE id = $1 AND hotel_id = $2 AND deleted_at IS NULL`,
      [currentId, hotelId]
    );
    if (rows.length === 0) {
      throw new AppError(400, 'Parent rate plan does not belong to this hotel');
    }
    currentId = rows[0].parent_rate_plan_id;
  }
}

async function assertPolicyInHotel(client, policyId, hotelId) {
  if (!policyId) return;
  const { rowCount } = await client.query(
    `SELECT 1 FROM cancellation_policies WHERE id = $1 AND hotel_id = $2`,
    [policyId, hotelId]
  );
  if (rowCount === 0) {
    throw new AppError(400, 'Cancellation policy does not belong to this hotel');
  }
}

function aggregatePlans(rows) {
  const map = new Map();
  for (const row of rows) {
    let plan = map.get(row.id);
    if (!plan) {
      plan = {
        id: row.id,
        hotel_id: row.hotel_id,
        code: row.code,
        name: row.name,
        description: row.description,
        meal_plan: row.meal_plan,
        parent_rate_plan_id: row.parent_rate_plan_id,
        derive_type: row.derive_type,
        derive_value: row.derive_value,
        cancellation_policy_id: row.cancellation_policy_id,
        is_refundable: row.is_refundable,
        min_los: row.min_los,
        max_los: row.max_los,
        advance_purchase_days: row.advance_purchase_days,
        is_public: row.is_public,
        valid_from: row.valid_from,
        valid_to: row.valid_to,
        is_active: row.is_active,
        created_at: row.created_at,
        updated_at: row.updated_at,
        room_type_ids: [],
      };
      map.set(row.id, plan);
    }
    if (row.room_type_id) {
      plan.room_type_ids.push(row.room_type_id);
    }
  }
  return Array.from(map.values());
}

export async function listRatePlans(hotelId) {
  await ensureHotelExists({ query }, hotelId);
  const { rows } = await query(
    `SELECT rp.id, rp.hotel_id, rp.code, rp.name, rp.description, rp.meal_plan,
            rp.parent_rate_plan_id, rp.derive_type, rp.derive_value,
            rp.cancellation_policy_id, rp.is_refundable, rp.min_los, rp.max_los,
            rp.advance_purchase_days, rp.is_public,
            rp.valid_from::text AS valid_from, rp.valid_to::text AS valid_to,
            rp.is_active, rp.created_at, rp.updated_at,
            rprt.room_type_id
     FROM rate_plans rp
     LEFT JOIN rate_plan_room_types rprt ON rprt.rate_plan_id = rp.id
     WHERE rp.hotel_id = $1 AND rp.deleted_at IS NULL
     ORDER BY rp.code`,
    [hotelId]
  );
  return aggregatePlans(rows);
}

export async function getRatePlanById(hotelId, id) {
  const { rows } = await query(
    `SELECT rp.id, rp.hotel_id, rp.code, rp.name, rp.description, rp.meal_plan,
            rp.parent_rate_plan_id, rp.derive_type, rp.derive_value,
            rp.cancellation_policy_id, rp.is_refundable, rp.min_los, rp.max_los,
            rp.advance_purchase_days, rp.is_public,
            rp.valid_from::text AS valid_from, rp.valid_to::text AS valid_to,
            rp.is_active, rp.created_at, rp.updated_at,
            rprt.room_type_id
     FROM rate_plans rp
     LEFT JOIN rate_plan_room_types rprt ON rprt.rate_plan_id = rp.id
     WHERE rp.id = $1 AND rp.hotel_id = $2 AND rp.deleted_at IS NULL`,
    [id, hotelId]
  );
  const list = aggregatePlans(rows);
  if (list.length === 0) {
    throw new AppError(404, 'Rate plan not found');
  }
  return list[0];
}

export async function createRatePlan(hotelId, data, actor) {
  let plan;
  try {
    plan = await tx(async (client) => {
      await ensureHotelExists(client, hotelId);
      await assertNoDerivationLoop(client, hotelId, null, data.parent_rate_plan_id ?? null);
      await assertPolicyInHotel(client, data.cancellation_policy_id ?? null, hotelId);

      const { rows } = await client.query(
        `INSERT INTO rate_plans (
           hotel_id, code, name, description, meal_plan,
           parent_rate_plan_id, derive_type, derive_value,
           cancellation_policy_id, is_refundable, min_los, max_los,
           advance_purchase_days, is_public, valid_from, valid_to, is_active
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::date,$16::date,$17)
         RETURNING ${RATE_PLAN_COLUMNS}`,
        [
          hotelId,
          data.code,
          data.name,
          data.description ?? null,
          data.meal_plan,
          data.parent_rate_plan_id ?? null,
          data.derive_type ?? null,
          data.derive_value ?? null,
          data.cancellation_policy_id ?? null,
          data.is_refundable,
          data.min_los,
          data.max_los ?? null,
          data.advance_purchase_days,
          data.is_public,
          data.valid_from ?? null,
          data.valid_to ?? null,
          data.is_active,
        ]
      );
      return { ...rows[0], room_type_ids: [] };
    });
  } catch (err) {
    mapUniqueError(err);
  }

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'rate_plan.create',
    entity: 'rate_plan',
    entityId: plan.id,
    hotelId,
    meta: { code: plan.code, name: plan.name, parent_rate_plan_id: plan.parent_rate_plan_id },
  });
  return plan;
}

export async function updateRatePlan(hotelId, id, data, actor) {
  let updated;
  try {
    updated = await tx(async (client) => {
      const { rows: existingRows } = await client.query(
        `SELECT ${RATE_PLAN_COLUMNS}
         FROM rate_plans
         WHERE id = $1 AND hotel_id = $2 AND deleted_at IS NULL
         FOR UPDATE`,
        [id, hotelId]
      );
      const existing = existingRows[0];
      if (!existing) {
        throw new AppError(404, 'Rate plan not found');
      }

      const merged = {
        code: data.code ?? existing.code,
        name: data.name ?? existing.name,
        description: data.description !== undefined ? data.description : existing.description,
        meal_plan: data.meal_plan ?? existing.meal_plan,
        parent_rate_plan_id:
          data.parent_rate_plan_id !== undefined
            ? data.parent_rate_plan_id
            : existing.parent_rate_plan_id,
        derive_type: data.derive_type !== undefined ? data.derive_type : existing.derive_type,
        derive_value:
          data.derive_value !== undefined
            ? data.derive_value
            : existing.derive_value !== null
              ? Number(existing.derive_value)
              : null,
        cancellation_policy_id:
          data.cancellation_policy_id !== undefined
            ? data.cancellation_policy_id
            : existing.cancellation_policy_id,
        is_refundable: data.is_refundable ?? existing.is_refundable,
        min_los: data.min_los ?? existing.min_los,
        max_los: data.max_los !== undefined ? data.max_los : existing.max_los,
        advance_purchase_days: data.advance_purchase_days ?? existing.advance_purchase_days,
        is_public: data.is_public ?? existing.is_public,
        valid_from: data.valid_from !== undefined ? data.valid_from : existing.valid_from,
        valid_to: data.valid_to !== undefined ? data.valid_to : existing.valid_to,
        is_active: data.is_active ?? existing.is_active,
      };

      const hasParent = merged.parent_rate_plan_id != null;
      const hasType = merged.derive_type != null;
      const hasVal = merged.derive_value != null;
      if (!((hasParent && hasType && hasVal) || (!hasParent && !hasType && !hasVal))) {
        throw new AppError(
          400,
          'parent_rate_plan_id, derive_type, and derive_value must all be set or all null'
        );
      }
      if (merged.max_los != null && merged.max_los < merged.min_los) {
        throw new AppError(400, 'max_los must be greater than or equal to min_los');
      }
      if (merged.valid_from && merged.valid_to && merged.valid_to < merged.valid_from) {
        throw new AppError(400, 'valid_to must be on or after valid_from');
      }

      await assertNoDerivationLoop(client, hotelId, id, merged.parent_rate_plan_id);
      await assertPolicyInHotel(client, merged.cancellation_policy_id, hotelId);

      const { rows } = await client.query(
        `UPDATE rate_plans
         SET code = $3, name = $4, description = $5, meal_plan = $6,
             parent_rate_plan_id = $7, derive_type = $8, derive_value = $9,
             cancellation_policy_id = $10, is_refundable = $11,
             min_los = $12, max_los = $13, advance_purchase_days = $14,
             is_public = $15, valid_from = $16::date, valid_to = $17::date,
             is_active = $18, updated_at = NOW()
         WHERE id = $1 AND hotel_id = $2
         RETURNING ${RATE_PLAN_COLUMNS}`,
        [
          id, hotelId, merged.code, merged.name, merged.description, merged.meal_plan,
          merged.parent_rate_plan_id, merged.derive_type, merged.derive_value,
          merged.cancellation_policy_id, merged.is_refundable,
          merged.min_los, merged.max_los, merged.advance_purchase_days,
          merged.is_public, merged.valid_from, merged.valid_to, merged.is_active,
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
    action: 'rate_plan.update',
    entity: 'rate_plan',
    entityId: id,
    hotelId,
    meta: { updatedFields: Object.keys(data) },
  });
  return updated;
}

export async function replaceRatePlanRoomTypes(hotelId, id, roomTypeIds, actor) {
  const uniqueIds = [...new Set(roomTypeIds)];

  const saved = await tx(async (client) => {
    const { rowCount } = await client.query(
      `SELECT 1 FROM rate_plans WHERE id = $1 AND hotel_id = $2 AND deleted_at IS NULL FOR UPDATE`,
      [id, hotelId]
    );
    if (rowCount === 0) {
      throw new AppError(404, 'Rate plan not found');
    }

    if (uniqueIds.length > 0) {
      const { rows } = await client.query(
        `SELECT id FROM room_types
         WHERE id = ANY($1::uuid[]) AND hotel_id = $2 AND deleted_at IS NULL`,
        [uniqueIds, hotelId]
      );
      const found = new Set(rows.map((r) => r.id));
      const missing = uniqueIds.filter((rtId) => !found.has(rtId));
      if (missing.length > 0) {
        throw new AppError(400, `Room type(s) do not belong to this hotel: ${missing.join(', ')}`);
      }
    }

    await client.query(`DELETE FROM rate_plan_room_types WHERE rate_plan_id = $1`, [id]);

    if (uniqueIds.length > 0) {
      await client.query(
        `INSERT INTO rate_plan_room_types (rate_plan_id, room_type_id)
         SELECT $1, unnest($2::uuid[])`,
        [id, uniqueIds]
      );
    }

    return uniqueIds;
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'rate_plan.replace_room_types',
    entity: 'rate_plan',
    entityId: id,
    hotelId,
    meta: { roomTypeIds: saved },
  });
  return saved;
}

export async function deleteRatePlan(hotelId, id, actor) {
  const deleted = await tx(async (client) => {
    const { rows: existingRows } = await client.query(
      `SELECT id, code, name
       FROM rate_plans
       WHERE id = $1 AND hotel_id = $2 AND deleted_at IS NULL
       FOR UPDATE`,
      [id, hotelId]
    );
    const existing = existingRows[0];
    if (!existing) {
      throw new AppError(404, 'Rate plan not found');
    }

    const { rowCount: resCount } = await client.query(
      `SELECT 1 FROM reservation_rooms WHERE rate_plan_id = $1 LIMIT 1`,
      [id]
    );
    if (resCount > 0) {
      throw new AppError(409, 'Cannot delete rate plan while reservations use it');
    }

    const { rowCount: childCount } = await client.query(
      `SELECT 1 FROM rate_plans WHERE parent_rate_plan_id = $1 AND deleted_at IS NULL LIMIT 1`,
      [id]
    );
    if (childCount > 0) {
      throw new AppError(409, 'Cannot delete rate plan while derived plans depend on it');
    }

    await client.query(
      `UPDATE rate_plans
       SET deleted_at = NOW(), is_active = FALSE, updated_at = NOW()
       WHERE id = $1 AND hotel_id = $2`,
      [id, hotelId]
    );
    return existing;
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'rate_plan.delete',
    entity: 'rate_plan',
    entityId: id,
    hotelId,
    meta: { code: deleted.code, name: deleted.name },
  });
}
