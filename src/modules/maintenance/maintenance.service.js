import { query, tx } from '../../database/db.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';
import { addDays, getHotelLocalDate, round2 } from '../../common/dates.js';
import { formatDocumentNumber, nextDocumentNumber } from '../../common/document-counters.js';
import { loadUserPermissions } from '../../common/permissions.js';
import { createRoomBlock, releaseRoomBlock } from '../housekeeping/housekeeping.service.js';

const WO_COLUMNS = `
  id, hotel_id, wo_no, title, description, source, source_ref,
  room_id, asset_id, location, category, priority, status,
  assigned_to, vendor_id, reported_by, due_at, started_at, completed_at,
  verified_by, verified_at, room_block_id, pm_schedule_id,
  pm_due_date::text AS pm_due_date,
  labour_minutes, cost_labour, cost_parts, cost_vendor,
  resolution_notes, created_at, updated_at
`;

const ASSET_COLUMNS = `
  id, hotel_id, asset_tag, name, category, room_id, location,
  manufacturer, model, serial_no,
  purchase_date::text AS purchase_date,
  purchase_cost,
  warranty_expiry::text AS warranty_expiry,
  vendor_id, status, notes, created_at
`;

const PM_COLUMNS = `
  id, hotel_id, asset_id, room_id, title, description, category,
  frequency_unit, frequency_value,
  next_due_date::text AS next_due_date,
  last_done_date::text AS last_done_date,
  lead_days, default_priority, assigned_to, checklist, is_active
`;

const ALLOWED_TRANSITIONS = {
  open: new Set(['assigned', 'cancelled']),
  assigned: new Set(['in_progress', 'on_hold', 'completed', 'cancelled']),
  in_progress: new Set(['on_hold', 'completed', 'cancelled']),
  on_hold: new Set(['in_progress', 'completed', 'cancelled']),
  completed: new Set(['verified', 'cancelled']),
  verified: new Set(),
  cancelled: new Set(),
};

function mapPgError(err, uniqueMsg = 'Record already exists') {
  if (err?.code === '23505') throw new AppError(409, uniqueMsg);
  throw err;
}

async function ensureHotel(executor, hotelId) {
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

async function ensureRoomInHotel(executor, hotelId, roomId) {
  if (!roomId) return;
  const { rowCount } = await executor.query(
    `SELECT 1 FROM rooms WHERE id = $1 AND hotel_id = $2 AND deleted_at IS NULL`,
    [roomId, hotelId]
  );
  if (rowCount === 0) throw new AppError(400, 'Room does not belong to this hotel');
}

async function ensureAssetInHotel(executor, hotelId, assetId) {
  if (!assetId) return null;
  const { rows } = await executor.query(
    `SELECT id, status FROM assets WHERE id = $1 AND hotel_id = $2`,
    [assetId, hotelId]
  );
  if (rows.length === 0) throw new AppError(400, 'Asset does not belong to this hotel');
  return rows[0];
}

async function ensureVendorExists(executor, vendorId) {
  if (!vendorId) return;
  const { rowCount } = await executor.query(
    `SELECT 1 FROM vendors WHERE id = $1`,
    [vendorId]
  );
  if (rowCount === 0) throw new AppError(400, 'Vendor not found');
}

function assertTransition(fromStatus, toStatus) {
  const allowed = ALLOWED_TRANSITIONS[fromStatus];
  if (!allowed || !allowed.has(toStatus)) {
    throw new AppError(409, `Invalid work order transition: ${fromStatus} -> ${toStatus}`);
  }
}

function assertEditable(status) {
  if (status === 'verified' || status === 'cancelled') {
    throw new AppError(409, `Work order is ${status} and read-only`);
  }
}

async function hasManagerOverride(actor, hotelId) {
  if (actor.isSuperAdmin) return true;
  const perms = await loadUserPermissions(actor.id);
  const hotelSet = perms.byHotel.get(hotelId);
  const canAssign = perms.global.has('work_order.assign') || hotelSet?.has('work_order.assign');
  const canVerify = perms.global.has('work_order.verify') || hotelSet?.has('work_order.verify');
  return Boolean(canAssign || canVerify);
}

async function assertOwnOrManager(actor, hotelId, assignedTo) {
  if (assignedTo && assignedTo === actor.id) return;
  const manager = await hasManagerOverride(actor, hotelId);
  if (!manager) {
    throw new AppError(403, 'Technicians can only update their own assigned work orders');
  }
}

async function insertWoEvent(client, workOrderId, { eventType, fromStatus = null, toStatus = null, comment = null, actorId = null }) {
  await client.query(
    `INSERT INTO work_order_events (work_order_id, event_type, from_status, to_status, comment, actor_id)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [workOrderId, eventType, fromStatus, toStatus, comment, actorId]
  );
}

// ==================== VENDORS (group-level) ====================

export async function listVendors({ category, active_only } = {}) {
  const conditions = [];
  const params = [];
  if (category) {
    params.push(category);
    conditions.push(`lower(category) = lower($${params.length})`);
  }
  if (active_only === 'true') {
    conditions.push('is_active = TRUE');
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const { rows } = await query(
    `SELECT id, name, category, contact_name, email, phone, address,
            tax_registration_no, payment_terms_days, is_active, created_at
     FROM vendors ${where}
     ORDER BY name ASC`,
    params
  );
  return rows;
}

export async function getVendorById(id) {
  const { rows } = await query(
    `SELECT id, name, category, contact_name, email, phone, address,
            tax_registration_no, payment_terms_days, is_active, created_at
     FROM vendors WHERE id = $1`,
    [id]
  );
  if (rows.length === 0) throw new AppError(404, 'Vendor not found');
  return rows[0];
}

export async function createVendor(data, actor) {
  const { rows } = await query(
    `INSERT INTO vendors (
       name, category, contact_name, email, phone, address,
       tax_registration_no, payment_terms_days, is_active
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     RETURNING id, name, category, contact_name, email, phone, address,
               tax_registration_no, payment_terms_days, is_active, created_at`,
    [
      data.name,
      data.category ?? null,
      data.contact_name ?? null,
      data.email ?? null,
      data.phone ?? null,
      data.address ?? null,
      data.tax_registration_no ?? null,
      data.payment_terms_days,
      data.is_active,
    ]
  );
  await writeAuditLog({
    actorId: actor.id,
    action: 'vendor.create',
    entity: 'vendor',
    entityId: rows[0].id,
    meta: { name: data.name },
  });
  return rows[0];
}

export async function updateVendor(id, data, actor) {
  const existing = await getVendorById(id);
  const { rows } = await query(
    `UPDATE vendors
     SET name = $2, category = $3, contact_name = $4, email = $5, phone = $6,
         address = $7, tax_registration_no = $8, payment_terms_days = $9, is_active = $10
     WHERE id = $1
     RETURNING id, name, category, contact_name, email, phone, address,
               tax_registration_no, payment_terms_days, is_active, created_at`,
    [
      id,
      data.name ?? existing.name,
      data.category !== undefined ? data.category : existing.category,
      data.contact_name !== undefined ? data.contact_name : existing.contact_name,
      data.email !== undefined ? data.email : existing.email,
      data.phone !== undefined ? data.phone : existing.phone,
      data.address !== undefined ? data.address : existing.address,
      data.tax_registration_no !== undefined ? data.tax_registration_no : existing.tax_registration_no,
      data.payment_terms_days ?? existing.payment_terms_days,
      data.is_active ?? existing.is_active,
    ]
  );
  await writeAuditLog({
    actorId: actor.id,
    action: 'vendor.update',
    entity: 'vendor',
    entityId: id,
    meta: { updatedFields: Object.keys(data) },
  });
  return rows[0];
}

export async function deleteVendor(id, actor) {
  await getVendorById(id);
  const { rows: refs } = await query(
    `SELECT (
       (SELECT count(*)::int FROM assets WHERE vendor_id = $1) +
       (SELECT count(*)::int FROM work_orders WHERE vendor_id = $1)
     ) AS cnt`,
    [id]
  );
  if (refs[0].cnt > 0) {
    throw new AppError(409, 'Vendor is referenced by assets or work orders; deactivate instead');
  }
  await query(`DELETE FROM vendors WHERE id = $1`, [id]);
  await writeAuditLog({
    actorId: actor.id,
    action: 'vendor.delete',
    entity: 'vendor',
    entityId: id,
  });
}

// ==================== ASSETS ====================

export async function listAssets(hotelId, { status, roomId, category } = {}) {
  await ensureHotel({ query }, hotelId);
  const conditions = ['hotel_id = $1'];
  const params = [hotelId];
  if (status) {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }
  if (roomId) {
    params.push(roomId);
    conditions.push(`room_id = $${params.length}`);
  }
  if (category) {
    params.push(category);
    conditions.push(`lower(category) = lower($${params.length})`);
  }

  const { rows } = await query(
    `SELECT ${ASSET_COLUMNS} FROM assets WHERE ${conditions.join(' AND ')} ORDER BY asset_tag ASC`,
    params
  );
  return rows;
}

export async function getAssetById(hotelId, id) {
  const { rows } = await query(
    `SELECT ${ASSET_COLUMNS} FROM assets WHERE id = $1 AND hotel_id = $2`,
    [id, hotelId]
  );
  if (rows.length === 0) throw new AppError(404, 'Asset not found');
  return rows[0];
}

export async function getAssetHistory(hotelId, id) {
  const asset = await getAssetById(hotelId, id);
  const { rows: workOrders } = await query(
    `SELECT id, wo_no, title, category, priority, status,
            labour_minutes, cost_labour, cost_parts, cost_vendor,
            completed_at, verified_at, created_at
     FROM work_orders
     WHERE hotel_id = $1 AND asset_id = $2
     ORDER BY created_at DESC`,
    [hotelId, id]
  );
  const totals = workOrders.reduce(
    (acc, wo) => {
      acc.labour = round2(acc.labour + Number(wo.cost_labour));
      acc.parts = round2(acc.parts + Number(wo.cost_parts));
      acc.vendor = round2(acc.vendor + Number(wo.cost_vendor));
      return acc;
    },
    { labour: 0, parts: 0, vendor: 0 }
  );
  totals.total = round2(totals.labour + totals.parts + totals.vendor);
  return { asset, work_orders: workOrders, costs: totals };
}

export async function getWarrantyAlerts(hotelId, days = 30) {
  const hotel = await ensureHotel({ query }, hotelId);
  const today = getHotelLocalDate(hotel.timezone);
  const until = addDays(today, days);
  const { rows } = await query(
    `SELECT ${ASSET_COLUMNS}
     FROM assets
     WHERE hotel_id = $1
       AND status <> 'retired'
       AND warranty_expiry IS NOT NULL
       AND warranty_expiry BETWEEN $2::date AND $3::date
     ORDER BY warranty_expiry ASC`,
    [hotelId, today, until]
  );
  return { from: today, to: until, data: rows };
}

export async function createAsset(hotelId, data, actor) {
  await ensureHotel({ query }, hotelId);
  await ensureRoomInHotel({ query }, hotelId, data.room_id);
  await ensureVendorExists({ query }, data.vendor_id);

  let asset;
  try {
    const { rows } = await query(
      `INSERT INTO assets (
         hotel_id, asset_tag, name, category, room_id, location,
         manufacturer, model, serial_no, purchase_date, purchase_cost,
         warranty_expiry, vendor_id, status, notes
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::date,$11,$12::date,$13,$14,$15)
       RETURNING ${ASSET_COLUMNS}`,
      [
        hotelId,
        data.asset_tag,
        data.name,
        data.category ?? null,
        data.room_id ?? null,
        data.location ?? null,
        data.manufacturer ?? null,
        data.model ?? null,
        data.serial_no ?? null,
        data.purchase_date ?? null,
        data.purchase_cost ?? null,
        data.warranty_expiry ?? null,
        data.vendor_id ?? null,
        data.status,
        data.notes ?? null,
      ]
    );
    asset = rows[0];
  } catch (err) {
    mapPgError(err, 'Asset tag already exists for this hotel');
  }

  await writeAuditLog({
    actorId: actor.id,
    action: 'asset.create',
    entity: 'asset',
    entityId: asset.id,
    hotelId,
    meta: { asset_tag: asset.asset_tag, name: asset.name },
  });
  return asset;
}

export async function updateAsset(hotelId, id, data, actor) {
  const existing = await getAssetById(hotelId, id);
  if (data.room_id !== undefined) await ensureRoomInHotel({ query }, hotelId, data.room_id);
  if (data.vendor_id !== undefined) await ensureVendorExists({ query }, data.vendor_id);

  let asset;
  try {
    const { rows } = await query(
      `UPDATE assets
       SET asset_tag = $3, name = $4, category = $5, room_id = $6, location = $7,
           manufacturer = $8, model = $9, serial_no = $10, purchase_date = $11::date,
           purchase_cost = $12, warranty_expiry = $13::date, vendor_id = $14,
           status = $15, notes = $16
       WHERE id = $1 AND hotel_id = $2
       RETURNING ${ASSET_COLUMNS}`,
      [
        id,
        hotelId,
        data.asset_tag ?? existing.asset_tag,
        data.name ?? existing.name,
        data.category !== undefined ? data.category : existing.category,
        data.room_id !== undefined ? data.room_id : existing.room_id,
        data.location !== undefined ? data.location : existing.location,
        data.manufacturer !== undefined ? data.manufacturer : existing.manufacturer,
        data.model !== undefined ? data.model : existing.model,
        data.serial_no !== undefined ? data.serial_no : existing.serial_no,
        data.purchase_date !== undefined ? data.purchase_date : existing.purchase_date,
        data.purchase_cost !== undefined ? data.purchase_cost : existing.purchase_cost,
        data.warranty_expiry !== undefined ? data.warranty_expiry : existing.warranty_expiry,
        data.vendor_id !== undefined ? data.vendor_id : existing.vendor_id,
        data.status ?? existing.status,
        data.notes !== undefined ? data.notes : existing.notes,
      ]
    );
    asset = rows[0];
  } catch (err) {
    mapPgError(err, 'Asset tag already exists for this hotel');
  }

  await writeAuditLog({
    actorId: actor.id,
    action: 'asset.update',
    entity: 'asset',
    entityId: id,
    hotelId,
    meta: { updatedFields: Object.keys(data) },
  });
  return asset;
}

export async function deleteAsset(hotelId, id, actor) {
  await getAssetById(hotelId, id);
  const { rowCount } = await query(
    `SELECT 1 FROM work_orders WHERE asset_id = $1 AND hotel_id = $2 LIMIT 1`,
    [id, hotelId]
  );
  if (rowCount > 0) {
    throw new AppError(409, 'Asset has work order history; mark it retired instead');
  }
  await query(`DELETE FROM assets WHERE id = $1 AND hotel_id = $2`, [id, hotelId]);
  await writeAuditLog({
    actorId: actor.id,
    action: 'asset.delete',
    entity: 'asset',
    entityId: id,
    hotelId,
  });
}

// ==================== PM SCHEDULES ====================

export async function listPmSchedules(hotelId) {
  await ensureHotel({ query }, hotelId);
  const { rows } = await query(
    `SELECT ${PM_COLUMNS} FROM pm_schedules WHERE hotel_id = $1 ORDER BY next_due_date ASC`,
    [hotelId]
  );
  return rows;
}

export async function createPmSchedule(hotelId, data, actor) {
  await ensureHotel({ query }, hotelId);
  await ensureRoomInHotel({ query }, hotelId, data.room_id);
  const asset = await ensureAssetInHotel({ query }, hotelId, data.asset_id);
  if (asset?.status === 'retired') {
    throw new AppError(409, 'Retired assets cannot receive preventive schedules');
  }

  const { rows } = await query(
    `INSERT INTO pm_schedules (
       hotel_id, asset_id, room_id, title, description, category,
       frequency_unit, frequency_value, next_due_date, lead_days,
       default_priority, assigned_to, checklist, is_active
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10,$11,$12,$13::jsonb,$14)
     RETURNING ${PM_COLUMNS}`,
    [
      hotelId,
      data.asset_id ?? null,
      data.room_id ?? null,
      data.title,
      data.description ?? null,
      data.category,
      data.frequency_unit,
      data.frequency_value,
      data.next_due_date,
      data.lead_days,
      data.default_priority,
      data.assigned_to ?? null,
      data.checklist ? JSON.stringify(data.checklist) : null,
      data.is_active,
    ]
  );

  await writeAuditLog({
    actorId: actor.id,
    action: 'pm_schedule.create',
    entity: 'pm_schedule',
    entityId: rows[0].id,
    hotelId,
    meta: { title: data.title, next_due_date: data.next_due_date },
  });
  return rows[0];
}

export async function updatePmSchedule(hotelId, id, data, actor) {
  const { rows: existingRows } = await query(
    `SELECT ${PM_COLUMNS} FROM pm_schedules WHERE id = $1 AND hotel_id = $2`,
    [id, hotelId]
  );
  const existing = existingRows[0];
  if (!existing) throw new AppError(404, 'PM schedule not found');

  if (data.room_id !== undefined) await ensureRoomInHotel({ query }, hotelId, data.room_id);
  if (data.asset_id !== undefined) {
    const asset = await ensureAssetInHotel({ query }, hotelId, data.asset_id);
    if (asset?.status === 'retired') {
      throw new AppError(409, 'Retired assets cannot receive preventive schedules');
    }
  }

  const { rows } = await query(
    `UPDATE pm_schedules
     SET asset_id = $3, room_id = $4, title = $5, description = $6, category = $7,
         frequency_unit = $8, frequency_value = $9, next_due_date = $10::date,
         lead_days = $11, default_priority = $12, assigned_to = $13,
         checklist = $14::jsonb, is_active = $15
     WHERE id = $1 AND hotel_id = $2
     RETURNING ${PM_COLUMNS}`,
    [
      id,
      hotelId,
      data.asset_id !== undefined ? data.asset_id : existing.asset_id,
      data.room_id !== undefined ? data.room_id : existing.room_id,
      data.title ?? existing.title,
      data.description !== undefined ? data.description : existing.description,
      data.category ?? existing.category,
      data.frequency_unit ?? existing.frequency_unit,
      data.frequency_value ?? existing.frequency_value,
      data.next_due_date ?? existing.next_due_date,
      data.lead_days ?? existing.lead_days,
      data.default_priority ?? existing.default_priority,
      data.assigned_to !== undefined ? data.assigned_to : existing.assigned_to,
      data.checklist !== undefined
        ? (data.checklist ? JSON.stringify(data.checklist) : null)
        : (existing.checklist ? JSON.stringify(existing.checklist) : null),
      data.is_active ?? existing.is_active,
    ]
  );

  await writeAuditLog({
    actorId: actor.id,
    action: 'pm_schedule.update',
    entity: 'pm_schedule',
    entityId: id,
    hotelId,
    meta: { updatedFields: Object.keys(data) },
  });
  return rows[0];
}

export async function deletePmSchedule(hotelId, id, actor) {
  const { rowCount } = await query(
    `DELETE FROM pm_schedules WHERE id = $1 AND hotel_id = $2`,
    [id, hotelId]
  );
  if (rowCount === 0) throw new AppError(404, 'PM schedule not found');
  await writeAuditLog({
    actorId: actor.id,
    action: 'pm_schedule.delete',
    entity: 'pm_schedule',
    entityId: id,
    hotelId,
  });
}

export async function generatePreventiveWorkOrders(targetHotelId = null) {
  const { rows: hotels } = await query(
    `SELECT id, timezone FROM hotels
     WHERE deleted_at IS NULL AND ($1::uuid IS NULL OR id = $1::uuid)`,
    [targetHotelId]
  );

  let createdCount = 0;
  for (const hotel of hotels) {
    const today = getHotelLocalDate(hotel.timezone);
    const period = today.slice(0, 4);

    createdCount += await tx(async (client) => {
      const { rows: due } = await client.query(
        `SELECT s.id, s.asset_id, s.room_id, s.title, s.description, s.category,
                s.next_due_date::text AS next_due_date, s.default_priority, s.assigned_to
         FROM pm_schedules s
         LEFT JOIN assets a ON a.id = s.asset_id
         WHERE s.hotel_id = $1
           AND s.is_active = TRUE
           AND (a.id IS NULL OR a.status <> 'retired')
           AND (s.next_due_date - s.lead_days) <= $2::date
           AND NOT EXISTS (
             SELECT 1 FROM work_orders wo
             WHERE wo.pm_schedule_id = s.id AND wo.pm_due_date = s.next_due_date
           )
         ORDER BY s.next_due_date ASC, s.id ASC
         FOR UPDATE OF s`,
        [hotel.id, today]
      );

      if (due.length === 0) return 0;

      const values = [];
      const placeholders = [];
      for (let i = 0; i < due.length; i += 1) {
        const s = due[i];
        const seq = await nextDocumentNumber(client, hotel.id, 'WO', period);
        const woNo = formatDocumentNumber('WO', period, seq);
        const status = s.assigned_to ? 'assigned' : 'open';
        const base = i * 12;
        placeholders.push(
          `($${base + 1},$${base + 2},$${base + 3},$${base + 4},'preventive',$${base + 5},$${base + 6},$${base + 7},$${base + 8},$${base + 9},$${base + 10},$${base + 11},$${base + 12}::date)`
        );
        values.push(
          hotel.id,
          woNo,
          s.title,
          s.description ?? null,
          s.room_id ?? null,
          s.asset_id ?? null,
          s.category || 'general',
          s.default_priority || 'normal',
          status,
          s.assigned_to ?? null,
          s.id,
          s.next_due_date
        );
      }

      const { rows: inserted } = await client.query(
        `INSERT INTO work_orders (
           hotel_id, wo_no, title, description, source,
           room_id, asset_id, category, priority, status,
           assigned_to, pm_schedule_id, pm_due_date
         )
         VALUES ${placeholders.join(',')}
         ON CONFLICT (pm_schedule_id, pm_due_date) WHERE pm_schedule_id IS NOT NULL DO NOTHING
         RETURNING id, status`,
        values
      );

      for (const wo of inserted) {
        await insertWoEvent(client, wo.id, {
          eventType: 'status_change',
          toStatus: wo.status,
          comment: 'Generated from preventive maintenance schedule',
        });
      }
      return inserted.length;
    });
  }

  return { created: createdCount };
}

// ==================== WORK ORDERS ====================

export async function listWorkOrders(hotelId, { status, priority, assignedTo, roomId, assetId } = {}) {
  await ensureHotel({ query }, hotelId);
  const conditions = ['hotel_id = $1'];
  const params = [hotelId];
  if (status) {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }
  if (priority) {
    params.push(priority);
    conditions.push(`priority = $${params.length}`);
  }
  if (assignedTo) {
    params.push(assignedTo);
    conditions.push(`assigned_to = $${params.length}`);
  }
  if (roomId) {
    params.push(roomId);
    conditions.push(`room_id = $${params.length}`);
  }
  if (assetId) {
    params.push(assetId);
    conditions.push(`asset_id = $${params.length}`);
  }

  const { rows } = await query(
    `SELECT ${WO_COLUMNS}
     FROM work_orders
     WHERE ${conditions.join(' AND ')}
     ORDER BY
       CASE priority WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'normal' THEN 3 ELSE 4 END,
       created_at DESC
     LIMIT 200`,
    params
  );
  return rows;
}

export async function getEscalationAlerts(hotelId) {
  await ensureHotel({ query }, hotelId);
  const { rows: overdue } = await query(
    `SELECT ${WO_COLUMNS}
     FROM work_orders
     WHERE hotel_id = $1
       AND status IN ('open','assigned','in_progress','on_hold')
       AND due_at IS NOT NULL
       AND due_at < NOW()
     ORDER BY due_at ASC`,
    [hotelId]
  );
  const { rows: unassignedCritical } = await query(
    `SELECT ${WO_COLUMNS}
     FROM work_orders
     WHERE hotel_id = $1
       AND priority = 'critical'
       AND status = 'open'
     ORDER BY created_at ASC`,
    [hotelId]
  );
  return { overdue, unassigned_critical: unassignedCritical };
}

export async function getWorkOrderById(hotelId, id) {
  const { rows } = await query(
    `SELECT ${WO_COLUMNS} FROM work_orders WHERE id = $1 AND hotel_id = $2`,
    [id, hotelId]
  );
  if (rows.length === 0) throw new AppError(404, 'Work order not found');

  const [{ rows: events }, { rows: parts }] = await Promise.all([
    query(
      `SELECT id, work_order_id, event_type, from_status, to_status, comment, actor_id, created_at
       FROM work_order_events
       WHERE work_order_id = $1
       ORDER BY created_at ASC, id ASC`,
      [id]
    ),
    query(
      `SELECT id, work_order_id, description, stock_item_id, quantity, unit_cost
       FROM work_order_parts
       WHERE work_order_id = $1
       ORDER BY id ASC`,
      [id]
    ),
  ]);

  return { ...rows[0], events, parts };
}

export async function createWorkOrder(hotelId, data, actor) {
  const hotel = await ensureHotel({ query }, hotelId);
  await ensureRoomInHotel({ query }, hotelId, data.room_id);
  await ensureAssetInHotel({ query }, hotelId, data.asset_id);
  await ensureVendorExists({ query }, data.vendor_id);

  let roomBlock = null;
  if (data.blocks_room) {
    roomBlock = await createRoomBlock(
      hotelId,
      {
        room_id: data.room_id,
        from_date: data.block_from,
        to_date: data.block_to,
        category: 'maintenance',
        reason: `Work Order: ${data.title}`,
        override_in_house: Boolean(data.override_in_house),
      },
      actor
    );
  }

  const period = getHotelLocalDate(hotel.timezone).slice(0, 4);
  let wo;
  try {
    wo = await tx(async (client) => {
      const seq = await nextDocumentNumber(client, hotelId, 'WO', period);
      const woNo = formatDocumentNumber('WO', period, seq);
      const status = data.assigned_to ? 'assigned' : 'open';

      const { rows } = await client.query(
        `INSERT INTO work_orders (
           hotel_id, wo_no, title, description, source, source_ref,
           room_id, asset_id, location, category, priority, status,
           assigned_to, vendor_id, reported_by, due_at, room_block_id
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::timestamptz,$17)
         RETURNING ${WO_COLUMNS}`,
        [
          hotelId,
          woNo,
          data.title,
          data.description ?? null,
          data.source,
          data.source_ref ?? null,
          data.room_id ?? null,
          data.asset_id ?? null,
          data.location ?? null,
          data.category,
          data.priority,
          status,
          data.assigned_to ?? null,
          data.vendor_id ?? null,
          actor.id,
          data.due_at ?? null,
          roomBlock?.id ?? null,
        ]
      );

      await insertWoEvent(client, rows[0].id, {
        eventType: 'status_change',
        toStatus: status,
        comment: data.description ?? 'Work order created',
        actorId: actor.id,
      });

      return rows[0];
    });
  } catch (err) {
    if (roomBlock) {
      await releaseRoomBlock(hotelId, roomBlock.id, actor).catch(() => {});
    }
    mapPgError(err, 'Work order with this source reference already exists');
  }

  await writeAuditLog({
    actorId: actor.id,
    action: 'work_order.create',
    entity: 'work_order',
    entityId: wo.id,
    hotelId,
    meta: { wo_no: wo.wo_no, priority: wo.priority, room_block_id: wo.room_block_id },
  });
  return {
    ...wo,
    warnings: roomBlock?.affected_reservation_rooms?.length
      ? [`Room block affects ${roomBlock.affected_reservation_rooms.length} reservation room(s)`]
      : [],
  };
}

export async function updateWorkOrder(hotelId, id, data, actor) {
  let existing = await getWorkOrderById(hotelId, id);
  assertEditable(existing.status);

  if (data.room_id !== undefined) await ensureRoomInHotel({ query }, hotelId, data.room_id);
  if (data.asset_id !== undefined) await ensureAssetInHotel({ query }, hotelId, data.asset_id);

  let newBlockId = existing.room_block_id;
  if (data.blocks_room === true && !existing.room_block_id) {
    const targetRoomId = data.room_id ?? existing.room_id;
    if (!targetRoomId || !data.block_from || !data.block_to) {
      throw new AppError(400, 'blocks_room requires room_id, block_from, and block_to');
    }
    const block = await createRoomBlock(
      hotelId,
      {
        room_id: targetRoomId,
        from_date: data.block_from,
        to_date: data.block_to,
        category: 'maintenance',
        reason: `Work Order ${existing.wo_no}: ${data.title ?? existing.title}`,
        override_in_house: Boolean(data.override_in_house),
      },
      actor
    );
    newBlockId = block.id;
  }

  const updated = await tx(async (client) => {
    const { rows: curRows } = await client.query(
      `SELECT ${WO_COLUMNS} FROM work_orders WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [id, hotelId]
    );
    const cur = curRows[0];
    if (!cur) throw new AppError(404, 'Work order not found');
    assertEditable(cur.status);

    const { rows } = await client.query(
      `UPDATE work_orders
       SET title = $3, description = $4, room_id = $5, asset_id = $6, location = $7,
           category = $8, priority = $9, due_at = $10::timestamptz,
           labour_minutes = $11, cost_labour = $12, cost_vendor = $13,
           resolution_notes = $14, room_block_id = $15, updated_at = NOW()
       WHERE id = $1 AND hotel_id = $2
       RETURNING ${WO_COLUMNS}`,
      [
        id,
        hotelId,
        data.title ?? cur.title,
        data.description !== undefined ? data.description : cur.description,
        data.room_id !== undefined ? data.room_id : cur.room_id,
        data.asset_id !== undefined ? data.asset_id : cur.asset_id,
        data.location !== undefined ? data.location : cur.location,
        data.category ?? cur.category,
        data.priority ?? cur.priority,
        data.due_at !== undefined ? data.due_at : cur.due_at,
        data.labour_minutes ?? cur.labour_minutes,
        data.cost_labour !== undefined ? round2(data.cost_labour) : cur.cost_labour,
        data.cost_vendor !== undefined ? round2(data.cost_vendor) : cur.cost_vendor,
        data.resolution_notes !== undefined ? data.resolution_notes : cur.resolution_notes,
        newBlockId,
      ]
    );

    if (
      (data.cost_labour !== undefined && Number(data.cost_labour) !== Number(cur.cost_labour)) ||
      (data.cost_vendor !== undefined && Number(data.cost_vendor) !== Number(cur.cost_vendor))
    ) {
      await insertWoEvent(client, id, {
        eventType: 'cost_added',
        comment: `Updated labour/vendor costs`,
        actorId: actor.id,
      });
    }
    return rows[0];
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'work_order.update',
    entity: 'work_order',
    entityId: id,
    hotelId,
    meta: { updatedFields: Object.keys(data) },
  });
  return updated;
}

export async function assignWorkOrder(hotelId, id, data, actor) {
  await ensureVendorExists({ query }, data.vendor_id);

  const updated = await tx(async (client) => {
    const { rows: curRows } = await client.query(
      `SELECT ${WO_COLUMNS} FROM work_orders WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [id, hotelId]
    );
    const cur = curRows[0];
    if (!cur) throw new AppError(404, 'Work order not found');
    assertEditable(cur.status);

    const nextStatus = cur.status === 'open' ? 'assigned' : cur.status;
    const { rows } = await client.query(
      `UPDATE work_orders
       SET assigned_to = $3, vendor_id = $4, status = $5, updated_at = NOW()
       WHERE id = $1 AND hotel_id = $2
       RETURNING ${WO_COLUMNS}`,
      [
        id,
        hotelId,
        data.assigned_to !== undefined ? data.assigned_to : cur.assigned_to,
        data.vendor_id !== undefined ? data.vendor_id : cur.vendor_id,
        nextStatus,
      ]
    );

    await insertWoEvent(client, id, {
      eventType: cur.status === 'open' ? 'status_change' : 'reassigned',
      fromStatus: cur.status,
      toStatus: nextStatus,
      comment: data.comment ?? 'Work order assigned',
      actorId: actor.id,
    });
    return rows[0];
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'work_order.assign',
    entity: 'work_order',
    entityId: id,
    hotelId,
    meta: { assigned_to: updated.assigned_to, vendor_id: updated.vendor_id },
  });
  return updated;
}

export async function startWorkOrder(hotelId, id, actor) {
  const updated = await tx(async (client) => {
    const { rows: curRows } = await client.query(
      `SELECT ${WO_COLUMNS} FROM work_orders WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [id, hotelId]
    );
    const cur = curRows[0];
    if (!cur) throw new AppError(404, 'Work order not found');
    await assertOwnOrManager(actor, hotelId, cur.assigned_to);
    assertTransition(cur.status, 'in_progress');

    const { rows } = await client.query(
      `UPDATE work_orders
       SET status = 'in_progress', started_at = COALESCE(started_at, NOW()), updated_at = NOW()
       WHERE id = $1 AND hotel_id = $2
       RETURNING ${WO_COLUMNS}`,
      [id, hotelId]
    );
    await insertWoEvent(client, id, {
      eventType: 'status_change',
      fromStatus: cur.status,
      toStatus: 'in_progress',
      actorId: actor.id,
    });
    return rows[0];
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'work_order.start',
    entity: 'work_order',
    entityId: id,
    hotelId,
  });
  return updated;
}

export async function holdWorkOrder(hotelId, id, { reason }, actor) {
  const updated = await tx(async (client) => {
    const { rows: curRows } = await client.query(
      `SELECT ${WO_COLUMNS} FROM work_orders WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [id, hotelId]
    );
    const cur = curRows[0];
    if (!cur) throw new AppError(404, 'Work order not found');
    assertTransition(cur.status, 'on_hold');

    const { rows } = await client.query(
      `UPDATE work_orders SET status = 'on_hold', updated_at = NOW()
       WHERE id = $1 AND hotel_id = $2
       RETURNING ${WO_COLUMNS}`,
      [id, hotelId]
    );
    await insertWoEvent(client, id, {
      eventType: 'status_change',
      fromStatus: cur.status,
      toStatus: 'on_hold',
      comment: reason,
      actorId: actor.id,
    });
    return rows[0];
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'work_order.hold',
    entity: 'work_order',
    entityId: id,
    hotelId,
    meta: { reason },
  });
  return updated;
}

export async function completeWorkOrder(hotelId, id, data, actor) {
  const updated = await tx(async (client) => {
    const { rows: curRows } = await client.query(
      `SELECT ${WO_COLUMNS} FROM work_orders WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [id, hotelId]
    );
    const cur = curRows[0];
    if (!cur) throw new AppError(404, 'Work order not found');
    await assertOwnOrManager(actor, hotelId, cur.assigned_to);
    assertTransition(cur.status, 'completed');

    const { rows } = await client.query(
      `UPDATE work_orders
       SET status = 'completed',
           completed_at = NOW(),
           resolution_notes = COALESCE($3, resolution_notes),
           labour_minutes = COALESCE($4, labour_minutes),
           cost_labour = COALESCE($5, cost_labour),
           cost_vendor = COALESCE($6, cost_vendor),
           updated_at = NOW()
       WHERE id = $1 AND hotel_id = $2
       RETURNING ${WO_COLUMNS}`,
      [
        id,
        hotelId,
        data.resolution_notes ?? null,
        data.labour_minutes ?? null,
        data.cost_labour !== undefined ? round2(data.cost_labour) : null,
        data.cost_vendor !== undefined ? round2(data.cost_vendor) : null,
      ]
    );
    await insertWoEvent(client, id, {
      eventType: 'status_change',
      fromStatus: cur.status,
      toStatus: 'completed',
      comment: data.resolution_notes ?? 'Completed',
      actorId: actor.id,
    });
    return rows[0];
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'work_order.complete',
    entity: 'work_order',
    entityId: id,
    hotelId,
  });
  return updated;
}

async function releaseLinkedBlockIfActive(hotelId, roomBlockId, actor) {
  if (!roomBlockId) return false;
  const { rows } = await query(
    `SELECT status FROM room_blocks WHERE id = $1 AND hotel_id = $2`,
    [roomBlockId, hotelId]
  );
  if (rows[0]?.status === 'active') {
    await releaseRoomBlock(hotelId, roomBlockId, actor);
    return true;
  }
  return false;
}

export async function verifyWorkOrder(hotelId, id, { comment }, actor) {
  const hotel = await ensureHotel({ query }, hotelId);
  const separateVerifier = Boolean(hotel.settings?.maintenance_separate_verifier);

  const updated = await tx(async (client) => {
    const { rows: curRows } = await client.query(
      `SELECT ${WO_COLUMNS} FROM work_orders WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [id, hotelId]
    );
    const cur = curRows[0];
    if (!cur) throw new AppError(404, 'Work order not found');
    assertTransition(cur.status, 'verified');

    if (separateVerifier && !actor.isSuperAdmin && cur.assigned_to === actor.id) {
      throw new AppError(403, 'Work order must be verified by someone other than the assigned technician');
    }

    const { rows } = await client.query(
      `UPDATE work_orders
       SET status = 'verified', verified_by = $3, verified_at = NOW(), updated_at = NOW()
       WHERE id = $1 AND hotel_id = $2
       RETURNING ${WO_COLUMNS}`,
      [id, hotelId, actor.id]
    );

    if (cur.pm_schedule_id) {
      const doneDate = getHotelLocalDate(hotel.timezone);
      await client.query(
        `UPDATE pm_schedules
         SET last_done_date = $2::date,
             next_due_date = ($2::date + CASE frequency_unit
               WHEN 'day' THEN make_interval(days => frequency_value)
               WHEN 'week' THEN make_interval(weeks => frequency_value)
               WHEN 'month' THEN make_interval(months => frequency_value)
               WHEN 'year' THEN make_interval(years => frequency_value)
             END)::date
         WHERE id = $1`,
        [cur.pm_schedule_id, doneDate]
      );
    }

    await insertWoEvent(client, id, {
      eventType: 'status_change',
      fromStatus: cur.status,
      toStatus: 'verified',
      comment: comment ?? 'Verified',
      actorId: actor.id,
    });
    return rows[0];
  });

  const blockReleased = await releaseLinkedBlockIfActive(hotelId, updated.room_block_id, actor);

  await writeAuditLog({
    actorId: actor.id,
    action: 'work_order.verify',
    entity: 'work_order',
    entityId: id,
    hotelId,
    meta: { room_block_released: blockReleased },
  });
  return { ...updated, room_block_released: blockReleased };
}

export async function cancelWorkOrder(hotelId, id, { reason }, actor) {
  const updated = await tx(async (client) => {
    const { rows: curRows } = await client.query(
      `SELECT ${WO_COLUMNS} FROM work_orders WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [id, hotelId]
    );
    const cur = curRows[0];
    if (!cur) throw new AppError(404, 'Work order not found');
    assertTransition(cur.status, 'cancelled');

    const { rows } = await client.query(
      `UPDATE work_orders SET status = 'cancelled', updated_at = NOW()
       WHERE id = $1 AND hotel_id = $2
       RETURNING ${WO_COLUMNS}`,
      [id, hotelId]
    );
    await insertWoEvent(client, id, {
      eventType: 'status_change',
      fromStatus: cur.status,
      toStatus: 'cancelled',
      comment: reason,
      actorId: actor.id,
    });
    return rows[0];
  });

  const blockReleased = await releaseLinkedBlockIfActive(hotelId, updated.room_block_id, actor);

  await writeAuditLog({
    actorId: actor.id,
    action: 'work_order.cancel',
    entity: 'work_order',
    entityId: id,
    hotelId,
    meta: { reason, room_block_released: blockReleased },
  });
  return { ...updated, room_block_released: blockReleased };
}

export async function addWorkOrderComment(hotelId, id, { comment }, actor) {
  const event = await tx(async (client) => {
    const { rowCount } = await client.query(
      `SELECT 1 FROM work_orders WHERE id = $1 AND hotel_id = $2`,
      [id, hotelId]
    );
    if (rowCount === 0) throw new AppError(404, 'Work order not found');

    const { rows } = await client.query(
      `INSERT INTO work_order_events (work_order_id, event_type, comment, actor_id)
       VALUES ($1, 'comment', $2, $3)
       RETURNING id, work_order_id, event_type, comment, actor_id, created_at`,
      [id, comment, actor.id]
    );
    return rows[0];
  });
  return event;
}

export async function addWorkOrderPart(hotelId, id, data, actor) {
  const result = await tx(async (client) => {
    const { rows: curRows } = await client.query(
      `SELECT id, status, assigned_to, cost_parts FROM work_orders
       WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [id, hotelId]
    );
    const cur = curRows[0];
    if (!cur) throw new AppError(404, 'Work order not found');
    assertEditable(cur.status);
    await assertOwnOrManager(actor, hotelId, cur.assigned_to);

    const { rows: partRows } = await client.query(
      `INSERT INTO work_order_parts (work_order_id, description, stock_item_id, quantity, unit_cost)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, work_order_id, description, stock_item_id, quantity, unit_cost`,
      [id, data.description, data.stock_item_id ?? null, data.quantity, round2(data.unit_cost)]
    );

    const partCost = round2(Number(data.quantity) * Number(data.unit_cost));
    const { rows: woRows } = await client.query(
      `UPDATE work_orders
       SET cost_parts = cost_parts + $2, updated_at = NOW()
       WHERE id = $1
       RETURNING cost_parts`,
      [id, partCost]
    );

    await insertWoEvent(client, id, {
      eventType: 'cost_added',
      comment: `Added part: ${data.description} (${data.quantity} x ${round2(data.unit_cost)})`,
      actorId: actor.id,
    });

    return { part: partRows[0], cost_parts: woRows[0].cost_parts };
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'work_order.part_add',
    entity: 'work_order',
    entityId: id,
    hotelId,
    meta: { description: data.description, cost_parts: result.cost_parts },
  });
  return result;
}

// ==================== OUTBOX CONSUMER ====================

export async function handleMaintenanceRequestEvent(event) {
  const hotelId = event.hotel_id;
  const { guest_request_id, room_id, priority } = event.payload || {};
  if (!hotelId || !guest_request_id) return;

  const { rows: reqRows } = await query(
    `SELECT id, description, priority, room_id, created_by
     FROM guest_requests WHERE id = $1 AND hotel_id = $2`,
    [guest_request_id, hotelId]
  );
  const gr = reqRows[0];
  if (!gr) return;

  const hotel = await ensureHotel({ query }, hotelId);
  const period = getHotelLocalDate(hotel.timezone).slice(0, 4);
  const rawPriority = priority || gr.priority;
  const woPriority = rawPriority === 'urgent'
    ? 'critical'
    : (['low', 'normal', 'high', 'critical'].includes(rawPriority) ? rawPriority : 'normal');

  await tx(async (client) => {
    const { rowCount: exists } = await client.query(
      `SELECT 1 FROM work_orders WHERE hotel_id = $1 AND source = 'guest_request' AND source_ref = $2`,
      [hotelId, guest_request_id]
    );
    if (exists > 0) return;

    const seq = await nextDocumentNumber(client, hotelId, 'WO', period);
    const woNo = formatDocumentNumber('WO', period, seq);
    const { rows } = await client.query(
      `INSERT INTO work_orders (
         hotel_id, wo_no, title, description, source, source_ref,
         room_id, category, priority, status, reported_by
       )
       VALUES ($1,$2,$3,$4,'guest_request',$5,$6,'general',$7,'open',$8)
       ON CONFLICT (hotel_id, source, source_ref) WHERE source_ref IS NOT NULL DO NOTHING
       RETURNING id`,
      [
        hotelId,
        woNo,
        `Guest request: ${(gr.description || 'Maintenance issue').slice(0, 140)}`,
        gr.description ?? null,
        guest_request_id,
        room_id ?? gr.room_id ?? null,
        woPriority,
        gr.created_by ?? null,
      ]
    );
    if (rows[0]) {
      await insertWoEvent(client, rows[0].id, {
        eventType: 'status_change',
        toStatus: 'open',
        comment: `Auto-created from guest request ${guest_request_id}`,
      });
    }
  });
}
