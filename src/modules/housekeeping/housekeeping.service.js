import crypto from 'node:crypto';
import { query, tx } from '../../database/db.js';
import { cache, invalidateHotelCache } from '../../common/cache.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';
import { getHotelLocalDate } from '../../common/dates.js';
import { ensureStarterChargeCodes, getChargeCodeByCode } from '../billing/billing.helpers.js';
import { openFolioInTx, postChargeInTx } from '../billing/billing.service.js';

const VALID_HK_STATUSES = new Set(['clean', 'dirty', 'inspected']);

// Single source of truth for changing rooms.housekeeping_status with audit log.
export async function changeRoomHousekeepingStatus(
  client,
  hotelId,
  roomId,
  toStatus,
  { changedBy = null, taskId = null } = {}
) {
  if (!VALID_HK_STATUSES.has(toStatus)) {
    throw new AppError(400, `Invalid housekeeping status: ${toStatus}`);
  }

  const { rows } = await client.query(
    `SELECT id, housekeeping_status FROM rooms WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
    [roomId, hotelId]
  );
  if (rows.length === 0) throw new AppError(404, 'Room not found in this hotel');

  const fromStatus = rows[0].housekeeping_status;
  await client.query(
    `UPDATE rooms SET housekeeping_status = $2, updated_at = NOW() WHERE id = $1`,
    [roomId, toStatus]
  );

  await client.query(
    `INSERT INTO room_hk_state (room_id, hotel_id, last_cleaned_at, last_inspected_at)
     VALUES ($1, $2,
       CASE WHEN $3 IN ('clean','inspected') THEN NOW() ELSE NULL END,
       CASE WHEN $3 = 'inspected' THEN NOW() ELSE NULL END)
     ON CONFLICT (room_id) DO UPDATE SET
       last_cleaned_at = CASE WHEN $3 IN ('clean','inspected') THEN NOW() ELSE room_hk_state.last_cleaned_at END,
       last_inspected_at = CASE WHEN $3 = 'inspected' THEN NOW() ELSE room_hk_state.last_inspected_at END`,
    [roomId, hotelId, toStatus]
  );

  await client.query(
    `INSERT INTO hk_status_log (hotel_id, room_id, from_status, to_status, changed_by, task_id)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [hotelId, roomId, fromStatus, toStatus, changedBy, taskId]
  );

  return { fromStatus, toStatus };
}

async function getHotel(executor, hotelId) {
  const { rows } = await executor.query(
    `SELECT h.id, h.timezone, COALESCE(hs.settings, '{}'::jsonb) AS settings
     FROM hotels h
     LEFT JOIN hotel_settings hs ON hs.hotel_id = h.id
     WHERE h.id = $1 AND h.deleted_at IS NULL`,
    [hotelId]
  );
  if (rows.length === 0) throw new AppError(404, 'Hotel not found');
  return rows[0];
}

// ---------- Board ----------

export async function getHousekeepingBoard(hotelId, date) {
  const hotel = await getHotel({ query }, hotelId);
  const targetDate = date ?? getHotelLocalDate(hotel.timezone);
  const cacheKey = `hotel:${hotelId}:hkboard:${targetDate}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const { rows } = await query(
    `SELECT rm.id AS room_id, rm.room_number, rm.status AS room_status,
            rm.housekeeping_status, rm.floor_id, f.floor_number,
            rt.code AS room_type_code, rt.name AS room_type_name,
            COALESCE(rhs.dnd, FALSE) AS dnd,
            COALESCE(rhs.service_requested, FALSE) AS service_requested,
            rhs.last_cleaned_at, rhs.last_inspected_at, rhs.notes AS hk_notes,
            s.id AS stay_id, s.expected_check_out::text AS expected_check_out,
            COALESCE(
              json_agg(
                json_build_object(
                  'id', t.id, 'task_type', t.task_type, 'status', t.status,
                  'priority', t.priority, 'assigned_to', t.assigned_to,
                  'workload_points', t.workload_points
                ) ORDER BY t.created_at ASC
              ) FILTER (WHERE t.id IS NOT NULL),
              '[]'::json
            ) AS tasks
     FROM rooms rm
     JOIN room_types rt ON rt.id = rm.room_type_id
     LEFT JOIN floors f ON f.id = rm.floor_id
     LEFT JOIN room_hk_state rhs ON rhs.room_id = rm.id
     LEFT JOIN stays s ON s.room_id = rm.id AND s.status = 'in_house'
     LEFT JOIN hk_tasks t ON t.room_id = rm.id AND t.scheduled_for = $2::date
     WHERE rm.hotel_id = $1 AND rm.deleted_at IS NULL
     GROUP BY rm.id, f.floor_number, rt.code, rt.name, rhs.room_id, s.id
     ORDER BY f.floor_number NULLS FIRST, rm.room_number ASC`,
    [hotelId, targetDate]
  );

  const payload = { date: targetDate, data: rows };
  cache.set(cacheKey, payload, 10_000);
  return payload;
}

// ---------- Tasks ----------

export async function listTasks(hotelId, { status, assignedTo, date } = {}) {
  const conditions = ['hotel_id = $1'];
  const params = [hotelId];
  if (status) {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }
  if (assignedTo) {
    params.push(assignedTo);
    conditions.push(`assigned_to = $${params.length}`);
  }
  if (date) {
    params.push(date);
    conditions.push(`scheduled_for = $${params.length}::date`);
  }

  const { rows } = await query(
    `SELECT id, hotel_id, room_id, task_type, status, priority, source,
            scheduled_for::text AS scheduled_for, assigned_to, workload_points,
            checklist, notes, started_at, completed_at, inspected_by,
            inspected_at, skip_reason, created_by, created_at
     FROM hk_tasks
     WHERE ${conditions.join(' AND ')}
     ORDER BY hk_tasks.scheduled_for DESC, created_at ASC
     LIMIT 200`,
    params
  );
  return rows;
}

export async function createTask(hotelId, data, actor) {
  const { rowCount: roomOk } = await query(
    `SELECT 1 FROM rooms WHERE id = $1 AND hotel_id = $2 AND deleted_at IS NULL`,
    [data.room_id, hotelId]
  );
  if (roomOk === 0) throw new AppError(400, 'Room does not belong to this hotel');

  const status = data.assigned_to ? 'assigned' : 'pending';
  const { rows } = await query(
    `INSERT INTO hk_tasks (
       hotel_id, room_id, task_type, status, priority, source,
       scheduled_for, assigned_to, workload_points, checklist, notes, created_by
     )
     VALUES ($1,$2,$3,$4,$5,'manual',$6::date,$7,$8,$9::jsonb,$10,$11)
     RETURNING *, scheduled_for::text AS scheduled_for`,
    [
      hotelId,
      data.room_id,
      data.task_type,
      status,
      data.priority,
      data.scheduled_for,
      data.assigned_to ?? null,
      data.workload_points,
      data.checklist ? JSON.stringify(data.checklist) : null,
      data.notes ?? null,
      actor.id,
    ]
  );

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'hk_task.create',
    entity: 'hk_task',
    entityId: rows[0].id,
    hotelId,
    meta: { room_id: data.room_id, task_type: data.task_type },
  });
  return rows[0];
}

export async function updateTask(hotelId, id, data, actor) {
  const { rows: existingRows } = await query(
    `SELECT * FROM hk_tasks WHERE id = $1 AND hotel_id = $2`,
    [id, hotelId]
  );
  const existing = existingRows[0];
  if (!existing) throw new AppError(404, 'Task not found');

  const { rows } = await query(
    `UPDATE hk_tasks
     SET status = $3, priority = $4, notes = $5, skip_reason = $6,
         checklist = $7::jsonb, workload_points = $8
     WHERE id = $1 AND hotel_id = $2
     RETURNING *, scheduled_for::text AS scheduled_for`,
    [
      id,
      hotelId,
      data.status ?? existing.status,
      data.priority ?? existing.priority,
      data.notes !== undefined ? data.notes : existing.notes,
      data.skip_reason !== undefined ? data.skip_reason : existing.skip_reason,
      data.checklist ? JSON.stringify(data.checklist) : existing.checklist ? JSON.stringify(existing.checklist) : null,
      data.workload_points ?? existing.workload_points,
    ]
  );

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'hk_task.update',
    entity: 'hk_task',
    entityId: id,
    hotelId,
    meta: { updatedFields: Object.keys(data) },
  });
  return rows[0];
}

export async function assignTasks(hotelId, { task_ids, assigned_to, attendant_ids }, actor) {
  const updated = await tx(async (client) => {
    const { rows: tasks } = await client.query(
      `SELECT id, workload_points FROM hk_tasks
       WHERE hotel_id = $1 AND id = ANY($2::uuid[])
       ORDER BY workload_points DESC, id ASC
       FOR UPDATE`,
      [hotelId, task_ids]
    );
    if (tasks.length !== new Set(task_ids).size) {
      throw new AppError(400, 'One or more tasks do not belong to this hotel');
    }

    const results = [];
    if (assigned_to) {
      const { rows } = await client.query(
        `UPDATE hk_tasks
         SET assigned_to = $3, status = CASE WHEN status = 'pending' THEN 'assigned' ELSE status END
         WHERE hotel_id = $1 AND id = ANY($2::uuid[])
         RETURNING id, assigned_to, status`,
        [hotelId, task_ids, assigned_to]
      );
      return rows;
    }

    // Auto-balance tasks across attendants by lowest total workload points.
    const load = new Map(attendant_ids.map((id) => [id, 0]));
    for (const task of tasks) {
      let bestId = attendant_ids[0];
      let minLoad = load.get(bestId);
      for (const attId of attendant_ids) {
        if (load.get(attId) < minLoad) {
          bestId = attId;
          minLoad = load.get(attId);
        }
      }
      load.set(bestId, minLoad + task.workload_points);

      const { rows } = await client.query(
        `UPDATE hk_tasks
         SET assigned_to = $2, status = CASE WHEN status = 'pending' THEN 'assigned' ELSE status END
         WHERE id = $1
         RETURNING id, assigned_to, status, workload_points`,
        [task.id, bestId]
      );
      results.push(rows[0]);
    }
    return results;
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'hk_task.assign',
    entity: 'hk_task',
    hotelId,
    meta: { count: updated.length },
  });
  return updated;
}

export async function getMyTasks(hotelId, userId) {
  const { rows } = await query(
    `SELECT t.*, t.scheduled_for::text AS scheduled_for, rm.room_number
     FROM hk_tasks t
     JOIN rooms rm ON rm.id = t.room_id
     WHERE t.hotel_id = $1
       AND t.assigned_to = $2
       AND t.status IN ('assigned', 'in_progress')
     ORDER BY t.priority DESC, t.scheduled_for ASC`,
    [hotelId, userId]
  );
  return rows;
}

export async function startTask(hotelId, taskId, actor) {
  const { rows: existingRows } = await query(
    `SELECT * FROM hk_tasks WHERE id = $1 AND hotel_id = $2`,
    [taskId, hotelId]
  );
  const task = existingRows[0];
  if (!task) throw new AppError(404, 'Task not found');
  if (task.assigned_to !== actor.id) {
    throw new AppError(403, 'You can only start tasks assigned to you');
  }
  if (!['assigned', 'in_progress'].includes(task.status)) {
    throw new AppError(409, `Cannot start task with status '${task.status}'`);
  }

  const { rows } = await query(
    `UPDATE hk_tasks
     SET status = 'in_progress', started_at = COALESCE(started_at, NOW())
     WHERE id = $1
     RETURNING *, scheduled_for::text AS scheduled_for`,
    [taskId]
  );

  invalidateHotelCache(hotelId);
  return rows[0];
}

export async function finishTask(hotelId, taskId, data, actor) {
  const updated = await tx(async (client) => {
    const hotel = await getHotel(client, hotelId);
    const { rows: existingRows } = await client.query(
      `SELECT * FROM hk_tasks WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [taskId, hotelId]
    );
    const task = existingRows[0];
    if (!task) throw new AppError(404, 'Task not found');
    if (task.assigned_to !== actor.id) {
      throw new AppError(403, 'You can only finish tasks assigned to you');
    }
    if (!['assigned', 'in_progress'].includes(task.status)) {
      throw new AppError(409, `Cannot finish task with status '${task.status}'`);
    }

    const finalStatus = hotel.settings?.hk_skip_inspection ? 'inspected' : 'done';
    const roomStatus = hotel.settings?.hk_skip_inspection ? 'inspected' : 'clean';

    const { rows } = await client.query(
      `UPDATE hk_tasks
       SET status = $2,
           completed_at = NOW(),
           checklist = COALESCE($3::jsonb, checklist),
           notes = COALESCE($4, notes)
       WHERE id = $1
       RETURNING *, scheduled_for::text AS scheduled_for`,
      [taskId, finalStatus, data.checklist ? JSON.stringify(data.checklist) : null, data.notes ?? null]
    );

    await changeRoomHousekeepingStatus(client, hotelId, task.room_id, roomStatus, {
      changedBy: actor.id,
      taskId: task.id,
    });

    return rows[0];
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'hk_task.finish',
    entity: 'hk_task',
    entityId: taskId,
    hotelId,
    meta: { room_id: updated.room_id, status: updated.status },
  });
  return updated;
}

export async function inspectTask(hotelId, taskId, { result, notes }, actor) {
  const updated = await tx(async (client) => {
    const { rows: existingRows } = await client.query(
      `SELECT * FROM hk_tasks WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [taskId, hotelId]
    );
    const task = existingRows[0];
    if (!task) throw new AppError(404, 'Task not found');
    if (task.status !== 'done') {
      throw new AppError(409, 'Only completed (done) tasks can be inspected');
    }

    if (result === 'pass') {
      const { rows } = await client.query(
        `UPDATE hk_tasks
         SET status = 'inspected', inspected_by = $2, inspected_at = NOW(), notes = COALESCE($3, notes)
         WHERE id = $1
         RETURNING *, scheduled_for::text AS scheduled_for`,
        [taskId, actor.id, notes ?? null]
      );
      await changeRoomHousekeepingStatus(client, hotelId, task.room_id, 'inspected', {
        changedBy: actor.id,
        taskId: task.id,
      });
      return rows[0];
    }

    const { rows } = await client.query(
      `UPDATE hk_tasks
       SET status = CASE WHEN assigned_to IS NOT NULL THEN 'assigned' ELSE 'pending' END,
           inspected_by = $2, inspected_at = NOW(), notes = $3
       WHERE id = $1
       RETURNING *, scheduled_for::text AS scheduled_for`,
      [taskId, actor.id, notes]
    );
    await changeRoomHousekeepingStatus(client, hotelId, task.room_id, 'dirty', {
      changedBy: actor.id,
      taskId: task.id,
    });
    return rows[0];
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: `hk_task.inspect_${result}`,
    entity: 'hk_task',
    entityId: taskId,
    hotelId,
    meta: { result, notes: notes ?? null },
  });
  return updated;
}

export async function updateRoomHkState(hotelId, roomId, data, actor) {
  const result = await tx(async (client) => {
    const { rowCount } = await client.query(
      `SELECT 1 FROM rooms WHERE id = $1 AND hotel_id = $2 AND deleted_at IS NULL`,
      [roomId, hotelId]
    );
    if (rowCount === 0) throw new AppError(404, 'Room not found in this hotel');

    if (data.housekeeping_status) {
      await changeRoomHousekeepingStatus(client, hotelId, roomId, data.housekeeping_status, {
        changedBy: actor.id,
      });
    }

    const { rows } = await client.query(
      `INSERT INTO room_hk_state (room_id, hotel_id, dnd, service_requested, notes)
       VALUES ($1, $2, COALESCE($3::boolean, FALSE), COALESCE($4::boolean, FALSE), $5)
       ON CONFLICT (room_id) DO UPDATE SET
         dnd = COALESCE($3::boolean, room_hk_state.dnd),
         service_requested = COALESCE($4::boolean, room_hk_state.service_requested),
         notes = CASE WHEN $6::boolean THEN $5 ELSE room_hk_state.notes END
       RETURNING *`,
      [roomId, hotelId, data.dnd ?? null, data.service_requested ?? null, data.notes ?? null, data.notes !== undefined]
    );
    return rows[0];
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'room_hk_state.update',
    entity: 'room',
    entityId: roomId,
    hotelId,
    meta: { updatedFields: Object.keys(data) },
  });
  return result;
}

// ---------- Room Blocks (OOO) ----------

export async function listRoomBlocks(hotelId) {
  const { rows } = await query(
    `SELECT rb.*, rm.room_number,
            rb.from_date::text AS from_date, rb.to_date::text AS to_date
     FROM room_blocks rb
     JOIN rooms rm ON rm.id = rb.room_id
     WHERE rb.hotel_id = $1
     ORDER BY rb.from_date DESC`,
    [hotelId]
  );
  return rows;
}

export async function createRoomBlock(hotelId, data, actor) {
  let block;
  try {
    block = await tx(async (client) => {
      const { rows: roomRows } = await client.query(
        `SELECT id, room_type_id, room_number FROM rooms
         WHERE id = $1 AND hotel_id = $2 AND deleted_at IS NULL FOR UPDATE`,
        [data.room_id, hotelId]
      );
      const room = roomRows[0];
      if (!room) throw new AppError(404, 'Room not found in this hotel');

      const { rowCount: inHouse } = await client.query(
        `SELECT 1 FROM stays WHERE room_id = $1 AND status = 'in_house' LIMIT 1`,
        [data.room_id]
      );
      if (inHouse > 0 && !data.override_in_house) {
        throw new AppError(409, 'Room currently has an in-house stay; move the guest first or override');
      }

      const { rows: blockRows } = await client.query(
        `INSERT INTO room_blocks (hotel_id, room_id, from_date, to_date, category, reason, status, created_by)
         VALUES ($1, $2, $3::date, $4::date, $5, $6, 'active', $7)
         RETURNING *, from_date::text AS from_date, to_date::text AS to_date`,
        [hotelId, data.room_id, data.from_date, data.to_date, data.category, data.reason, actor.id]
      );

      // Update inventory out_of_order counts and reject if booked rooms would exceed sellable rooms.
      const { rows: invCheck } = await client.query(
        `SELECT stay_date::text AS stay_date, total_rooms, out_of_order, sold
         FROM room_inventory
         WHERE hotel_id = $1
           AND room_type_id = $2
           AND stay_date BETWEEN $3::date AND $4::date
         FOR UPDATE`,
        [hotelId, room.room_type_id, data.from_date, data.to_date]
      );

      for (const inv of invCheck) {
        if (inv.total_rooms - (inv.out_of_order + 1) < inv.sold) {
          throw new AppError(
            409,
            `Blocking room would oversell ${inv.stay_date} (sold=${inv.sold})`
          );
        }
      }

      await client.query(
        `UPDATE room_inventory
         SET out_of_order = out_of_order + 1
         WHERE hotel_id = $1
           AND room_type_id = $2
           AND stay_date BETWEEN $3::date AND $4::date`,
        [hotelId, room.room_type_id, data.from_date, data.to_date]
      );

      const { rows: flagged } = await client.query(
        `SELECT id, reservation_id FROM reservation_rooms
         WHERE assigned_room_id = $1
           AND status IN ('confirmed', 'checked_in')
           AND daterange(check_in, check_out) && daterange($2::date, ($3::date + INTERVAL '1 day')::date)`,
        [data.room_id, data.from_date, data.to_date]
      );

      return { ...blockRows[0], affected_reservation_rooms: flagged };
    });
  } catch (err) {
    if (err?.code === '23P01') {
      throw new AppError(409, 'Room already has an overlapping active block');
    }
    throw err;
  }

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'room_block.create',
    entity: 'room_block',
    entityId: block.id,
    hotelId,
    meta: { room_id: data.room_id, from_date: data.from_date, to_date: data.to_date, category: data.category },
  });
  return block;
}

export async function releaseRoomBlock(hotelId, blockId, actor) {
  const released = await tx(async (client) => {
    const { rows } = await client.query(
      `SELECT rb.*, rm.room_type_id,
              rb.from_date::text AS from_date, rb.to_date::text AS to_date
       FROM room_blocks rb
       JOIN rooms rm ON rm.id = rb.room_id
       WHERE rb.id = $1 AND rb.hotel_id = $2
       FOR UPDATE OF rb`,
      [blockId, hotelId]
    );
    const block = rows[0];
    if (!block) throw new AppError(404, 'Room block not found');
    if (block.status === 'released') throw new AppError(409, 'Room block is already released');

    await client.query(
      `UPDATE room_inventory
       SET out_of_order = GREATEST(0, out_of_order - 1)
       WHERE hotel_id = $1
         AND room_type_id = $2
         AND stay_date BETWEEN $3::date AND $4::date`,
      [hotelId, block.room_type_id, block.from_date, block.to_date]
    );

    const { rows: updated } = await client.query(
      `UPDATE room_blocks
       SET status = 'released', released_at = NOW()
       WHERE id = $1
       RETURNING *, from_date::text AS from_date, to_date::text AS to_date`,
      [blockId]
    );
    return updated[0];
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'room_block.release',
    entity: 'room_block',
    entityId: blockId,
    hotelId,
  });
  return released;
}

// ---------- Linen ----------

export async function listLinenItems(hotelId) {
  const { rows } = await query(
    `SELECT * FROM linen_items WHERE hotel_id = $1 ORDER BY name`,
    [hotelId]
  );
  return rows;
}

export async function createLinenItem(hotelId, data, actor) {
  const { rows } = await query(
    `INSERT INTO linen_items (hotel_id, name, par_level, is_active)
     VALUES ($1, $2, $3, $4)
     RETURNING *`,
    [hotelId, data.name, data.par_level, data.is_active]
  );
  await writeAuditLog({
    actorId: actor.id,
    action: 'linen_item.create',
    entity: 'linen_item',
    entityId: rows[0].id,
    hotelId,
    meta: { name: data.name },
  });
  return rows[0];
}

export async function updateLinenItem(hotelId, id, data, actor) {
  const { rows: existingRows } = await query(
    `SELECT * FROM linen_items WHERE id = $1 AND hotel_id = $2`,
    [id, hotelId]
  );
  if (existingRows.length === 0) throw new AppError(404, 'Linen item not found');
  const existing = existingRows[0];

  const { rows } = await query(
    `UPDATE linen_items SET name = $3, par_level = $4, is_active = $5
     WHERE id = $1 AND hotel_id = $2 RETURNING *`,
    [id, hotelId, data.name ?? existing.name, data.par_level ?? existing.par_level, data.is_active ?? existing.is_active]
  );
  await writeAuditLog({
    actorId: actor.id,
    action: 'linen_item.update',
    entity: 'linen_item',
    entityId: id,
    hotelId,
    meta: { updatedFields: Object.keys(data) },
  });
  return rows[0];
}

export async function getLinenStock(hotelId) {
  const { rows } = await query(
    `SELECT li.id, li.name, li.par_level,
            COALESCE(MAX(CASE WHEN ls.state = 'clean' THEN ls.quantity END), 0)::int AS clean,
            COALESCE(MAX(CASE WHEN ls.state = 'in_use' THEN ls.quantity END), 0)::int AS in_use,
            COALESCE(MAX(CASE WHEN ls.state = 'laundry' THEN ls.quantity END), 0)::int AS laundry,
            COALESCE(MAX(CASE WHEN ls.state = 'discarded' THEN ls.quantity END), 0)::int AS discarded
     FROM linen_items li
     LEFT JOIN linen_stock ls ON ls.linen_item_id = li.id
     WHERE li.hotel_id = $1
     GROUP BY li.id
     ORDER BY li.name`,
    [hotelId]
  );

  return rows.map((r) => ({ ...r, low_stock: r.clean < r.par_level }));
}

export async function recordLinenMovement(hotelId, data, actor) {
  const result = await tx(async (client) => {
    const { rowCount } = await client.query(
      `SELECT 1 FROM linen_items WHERE id = $1 AND hotel_id = $2`,
      [data.linen_item_id, hotelId]
    );
    if (rowCount === 0) throw new AppError(404, 'Linen item not found in this hotel');

    if (data.from_state) {
      await client.query(
        `INSERT INTO linen_stock (linen_item_id, state, quantity)
         VALUES ($1, $2, 0)
         ON CONFLICT (linen_item_id, state) DO NOTHING`,
        [data.linen_item_id, data.from_state]
      );
      const { rows: src } = await client.query(
        `SELECT quantity FROM linen_stock WHERE linen_item_id = $1 AND state = $2 FOR UPDATE`,
        [data.linen_item_id, data.from_state]
      );
      if (src[0].quantity < data.quantity) {
        throw new AppError(409, `Insufficient '${data.from_state}' linen stock (available=${src[0].quantity})`);
      }
      await client.query(
        `UPDATE linen_stock SET quantity = quantity - $3 WHERE linen_item_id = $1 AND state = $2`,
        [data.linen_item_id, data.from_state, data.quantity]
      );
    }

    if (data.to_state) {
      await client.query(
        `INSERT INTO linen_stock (linen_item_id, state, quantity)
         VALUES ($1, $2, $3)
         ON CONFLICT (linen_item_id, state) DO UPDATE SET quantity = linen_stock.quantity + $3`,
        [data.linen_item_id, data.to_state, data.quantity]
      );
    }

    const { rows: mvRows } = await client.query(
      `INSERT INTO linen_movements (linen_item_id, hotel_id, from_state, to_state, quantity, room_id, note, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [data.linen_item_id, hotelId, data.from_state ?? null, data.to_state ?? null, data.quantity, data.room_id ?? null, data.note ?? null, actor.id]
    );

    return mvRows[0];
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'linen.movement',
    entity: 'linen_item',
    entityId: data.linen_item_id,
    hotelId,
    meta: { from_state: data.from_state, to_state: data.to_state, quantity: data.quantity },
  });
  return result;
}

// ---------- Lost & Found ----------

export async function listLostFound(hotelId) {
  const { rows } = await query(
    `SELECT id, hotel_id, reference_no, description, category, found_location,
            room_id, found_date::text AS found_date, found_by, storage_location,
            photo_keys, guest_id, stay_id, status, claimed_by_name, claimed_at,
            claim_verified_by, dispose_after::text AS dispose_after, created_at
     FROM lost_found_items
     WHERE hotel_id = $1
     ORDER BY lost_found_items.found_date DESC, created_at DESC
     LIMIT 200`,
    [hotelId]
  );
  return rows;
}

export async function createLostFound(hotelId, data, actor) {
  const refNo = `LF-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const { rows } = await query(
    `INSERT INTO lost_found_items (
       hotel_id, reference_no, description, category, found_location,
       room_id, found_date, found_by, storage_location, photo_keys,
       guest_id, stay_id, dispose_after
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8,$9,$10::text[],$11,$12,$13::date)
     RETURNING *, found_date::text AS found_date, dispose_after::text AS dispose_after`,
    [
      hotelId,
      refNo,
      data.description,
      data.category ?? null,
      data.found_location ?? null,
      data.room_id ?? null,
      data.found_date,
      actor.id,
      data.storage_location ?? null,
      data.photo_keys,
      data.guest_id ?? null,
      data.stay_id ?? null,
      data.dispose_after ?? null,
    ]
  );

  await writeAuditLog({
    actorId: actor.id,
    action: 'lost_found.create',
    entity: 'lost_found_item',
    entityId: rows[0].id,
    hotelId,
    meta: { reference_no: refNo },
  });
  return rows[0];
}

export async function updateLostFound(hotelId, id, data, actor) {
  const { rows: existingRows } = await query(
    `SELECT id, hotel_id, reference_no, description, category, found_location,
            room_id, found_date::text AS found_date, found_by, storage_location,
            photo_keys, guest_id, stay_id, status, claimed_by_name, claimed_at,
            claim_verified_by, dispose_after::text AS dispose_after, created_at
     FROM lost_found_items WHERE id = $1 AND hotel_id = $2`,
    [id, hotelId]
  );
  const existing = existingRows[0];
  if (!existing) throw new AppError(404, 'Lost & found item not found');

  const nextStatus = data.status ?? existing.status;
  const isClaiming = nextStatus === 'claimed';
  const claimedByName = data.claimed_by_name !== undefined ? data.claimed_by_name : existing.claimed_by_name;

  if (isClaiming && !claimedByName) {
    throw new AppError(400, 'claimed_by_name is required when marking an item as claimed');
  }

  const { rows } = await query(
    `UPDATE lost_found_items
     SET status = $3,
         storage_location = $4,
         guest_id = $5,
         stay_id = $6,
         claimed_by_name = $7,
         claimed_at = CASE WHEN $8::boolean THEN COALESCE(claimed_at, NOW()) ELSE claimed_at END,
         claim_verified_by = CASE WHEN $8::boolean THEN COALESCE(claim_verified_by, $9::uuid) ELSE claim_verified_by END,
         dispose_after = $10::date
     WHERE id = $1 AND hotel_id = $2
     RETURNING *, found_date::text AS found_date, dispose_after::text AS dispose_after`,
    [
      id,
      hotelId,
      nextStatus,
      data.storage_location !== undefined ? data.storage_location : existing.storage_location,
      data.guest_id !== undefined ? data.guest_id : existing.guest_id,
      data.stay_id !== undefined ? data.stay_id : existing.stay_id,
      claimedByName,
      isClaiming,
      actor.id,
      data.dispose_after !== undefined ? data.dispose_after : existing.dispose_after,
    ]
  );

  await writeAuditLog({
    actorId: actor.id,
    action: 'lost_found.update',
    entity: 'lost_found_item',
    entityId: id,
    hotelId,
    meta: { status: nextStatus },
  });
  return rows[0];
}

// ---------- Minibar Posting ----------

export async function postMinibarCharge(hotelId, roomId, items, actor) {
  const result = await tx(async (client) => {
    const { rows: stayRows } = await client.query(
      `SELECT id, reservation_id FROM stays
       WHERE hotel_id = $1 AND room_id = $2 AND status = 'in_house'
       LIMIT 1`,
      [hotelId, roomId]
    );
    const stay = stayRows[0];
    if (!stay) throw new AppError(409, 'No active in-house stay found for this room');

    let { rows: folioRows } = await client.query(
      `SELECT id FROM folios WHERE stay_id = $1 AND status = 'open' ORDER BY created_at ASC LIMIT 1`,
      [stay.id]
    );
    let folioId = folioRows[0]?.id;
    if (!folioId) {
      const opened = await openFolioInTx(client, hotelId, {
        folio_type: 'guest',
        reservation_id: stay.reservation_id,
        stay_id: stay.id,
      });
      folioId = opened.id;
    }

    await ensureStarterChargeCodes(client, hotelId);
    const minibarCC = await getChargeCodeByCode(client, hotelId, 'MINIBAR');

    const posted = [];
    for (const item of items) {
      const res = await postChargeInTx(
        client,
        hotelId,
        folioId,
        {
          charge_code_id: minibarCC.id,
          description: `Minibar: ${item.description}`,
          quantity: item.quantity,
          unit_amount: item.unit_amount,
          source: 'housekeeping',
          source_ref: roomId,
        },
        actor.id
      );
      posted.push(res.charge);
    }

    return { folio_id: folioId, charges: posted };
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'minibar.post',
    entity: 'folio',
    entityId: result.folio_id,
    hotelId,
    meta: { room_id: roomId, items: items.length },
  });
  return result;
}

// ---------- Outbox Consumers & Daily Job ----------

export async function handleCheckoutHkEvent(event) {
  const { room_id } = event.payload ?? {};
  const hotelId = event.hotel_id;
  if (!room_id || !hotelId) return;

  await tx(async (client) => {
    const hotel = await getHotel(client, hotelId);
    const today = getHotelLocalDate(hotel.timezone);

    await changeRoomHousekeepingStatus(client, hotelId, room_id, 'dirty');

    const { rowCount: arrivalToday } = await client.query(
      `SELECT 1 FROM reservation_rooms
       WHERE assigned_room_id = $1 AND check_in = $2::date AND status = 'confirmed' LIMIT 1`,
      [room_id, today]
    );

    await client.query(
      `INSERT INTO hk_tasks (hotel_id, room_id, task_type, status, priority, source, scheduled_for, workload_points)
       VALUES ($1, $2, 'checkout_clean', 'pending', $3, 'auto', $4::date, 2)
       ON CONFLICT (room_id, task_type, scheduled_for) WHERE source = 'auto' AND status <> 'skipped' DO NOTHING`,
      [hotelId, room_id, arrivalToday > 0 ? 'high' : 'normal', today]
    );
  });

  invalidateHotelCache(hotelId);
}

export async function handleRoomMovedHkEvent(event) {
  const { from_room_id } = event.payload ?? {};
  const hotelId = event.hotel_id;
  if (!from_room_id || !hotelId) return;

  await handleCheckoutHkEvent({ hotel_id: hotelId, payload: { room_id: from_room_id } });
}

export async function generateDailyHousekeepingTasks(hotelId = null) {
  const { rows: hotels } = await query(
    `SELECT id, timezone FROM hotels WHERE deleted_at IS NULL AND ($1::uuid IS NULL OR id = $1::uuid)`,
    [hotelId]
  );

  let createdCount = 0;
  for (const h of hotels) {
    const today = getHotelLocalDate(h.timezone);
    const res = await query(
      `INSERT INTO hk_tasks (hotel_id, room_id, task_type, status, priority, source, scheduled_for, workload_points)
       SELECT s.hotel_id, s.room_id, 'stayover_clean', 'pending', 'normal', 'auto', $2::date, 1
       FROM stays s
       LEFT JOIN room_hk_state rhs ON rhs.room_id = s.room_id
       WHERE s.hotel_id = $1
         AND s.status = 'in_house'
         AND COALESCE(rhs.dnd, FALSE) = FALSE
       ON CONFLICT (room_id, task_type, scheduled_for) WHERE source = 'auto' AND status <> 'skipped' DO NOTHING`,
      [h.id, today]
    );
    createdCount += res.rowCount;
    invalidateHotelCache(h.id);
  }
  return { createdCount };
}
