import { query, tx } from '../../database/db.js';
import { cache, invalidateHotelCache } from '../../common/cache.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';
import { round2 } from '../../common/dates.js';
import { formatDocumentNumber, nextDocumentNumber } from '../../common/document-counters.js';
import { enqueueOutboxEvent } from '../../common/outbox.js';
import { getEffectiveTaxRules } from '../tax-rules/tax-rules.service.js';
import {
  calculateTaxesForCharge,
  ensureStarterChargeCodes,
  generateFolioNo,
  getChargeCodeByCode,
  getOrInitBusinessDate,
} from '../billing/billing.helpers.js';
import { createPayment } from '../billing/billing.service.js';

const ORDER_COLUMNS = `
  id, hotel_id, outlet_id, order_no, order_type, table_id, stay_id, room_id, guest_id,
  covers, status, subtotal, discount_amount, tax_amount, total, folio_id,
  business_date::text AS business_date, server_id, notes, opened_at, closed_at
`;

const ORDER_ITEM_COLUMNS = `
  id, order_id, menu_item_id, kot_id, name_snapshot, quantity, unit_price,
  modifiers, notes, status, void_reason, voided_by
`;

const KOT_TRANSITIONS = {
  pending: new Set(['preparing', 'ready', 'cancelled']),
  preparing: new Set(['ready', 'cancelled']),
  ready: new Set(['served', 'cancelled']),
  served: new Set(),
  cancelled: new Set(),
};

function mapUnique(err, msg) {
  if (err?.code === '23505') throw new AppError(409, msg);
  throw err;
}

async function ensureHotel(executor, hotelId) {
  const { rows } = await executor.query(
    `SELECT id, code, currency_code, timezone FROM hotels WHERE id = $1 AND deleted_at IS NULL`,
    [hotelId]
  );
  if (rows.length === 0) throw new AppError(404, 'Hotel not found');
  return rows[0];
}

async function ensureOutlet(executor, hotelId, outletId) {
  const { rows } = await executor.query(
    `SELECT id, hotel_id, code, name, outlet_type, charge_code_id, tax_applies_to, opening_hours, is_active
     FROM outlets WHERE id = $1 AND hotel_id = $2`,
    [outletId, hotelId]
  );
  if (rows.length === 0) throw new AppError(404, 'Outlet not found in this hotel');
  return rows[0];
}

async function ensureTableInOutlet(executor, outletId, tableId) {
  const { rows } = await executor.query(
    `SELECT id, outlet_id, table_no, seats, section FROM dining_tables WHERE id = $1 AND outlet_id = $2`,
    [tableId, outletId]
  );
  if (rows.length === 0) throw new AppError(400, 'Dining table does not belong to this outlet');
  return rows[0];
}

function computeModifiersTotal(modifiers) {
  if (!Array.isArray(modifiers)) return 0;
  return round2(modifiers.reduce((sum, m) => sum + Number(m.price_delta ?? 0), 0));
}

function computeOrderSubtotal(items) {
  let subtotal = 0;
  for (const item of items) {
    if (item.status === 'void') continue;
    const unit = Number(item.unit_price) + computeModifiersTotal(item.modifiers);
    subtotal = round2(subtotal + unit * Number(item.quantity));
  }
  return subtotal;
}

async function calculateBillTotals(client, hotelId, order, outlet, items) {
  const subtotal = computeOrderSubtotal(items);
  const discount = Math.min(round2(Number(order.discount_amount ?? 0)), subtotal);
  const taxableAmount = round2(Math.max(0, subtotal - discount));

  const taxRules = await getEffectiveTaxRules(hotelId, order.business_date, outlet.tax_applies_to);
  const { lines, exclusiveTotal, taxTotal } = calculateTaxesForCharge(
    taxableAmount,
    taxableAmount,
    taxRules
  );
  const total = round2(taxableAmount + exclusiveTotal);
  return { subtotal, discount, taxableAmount, taxLines: lines, taxTotal, exclusiveTotal, total };
}

// ==================== OUTLETS, STATIONS, MENU, TABLES ====================

export async function listOutlets(hotelId) {
  await ensureHotel({ query }, hotelId);
  const { rows } = await query(
    `SELECT id, hotel_id, code, name, outlet_type, charge_code_id, tax_applies_to, opening_hours, is_active
     FROM outlets WHERE hotel_id = $1 ORDER BY name ASC`,
    [hotelId]
  );
  return rows;
}

export async function createOutlet(hotelId, data, actor) {
  await ensureHotel({ query }, hotelId);
  if (data.charge_code_id) {
    const { rowCount } = await query(
      `SELECT 1 FROM charge_codes WHERE id = $1 AND hotel_id = $2`,
      [data.charge_code_id, hotelId]
    );
    if (rowCount === 0) throw new AppError(400, 'Charge code does not belong to this hotel');
  }

  let outlet;
  try {
    const { rows } = await query(
      `INSERT INTO outlets (hotel_id, code, name, outlet_type, charge_code_id, tax_applies_to, opening_hours, is_active)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)
       RETURNING id, hotel_id, code, name, outlet_type, charge_code_id, tax_applies_to, opening_hours, is_active`,
      [
        hotelId,
        data.code,
        data.name,
        data.outlet_type,
        data.charge_code_id ?? null,
        data.tax_applies_to,
        data.opening_hours ? JSON.stringify(data.opening_hours) : null,
        data.is_active,
      ]
    );
    outlet = rows[0];
  } catch (err) {
    mapUnique(err, 'Outlet code already exists for this hotel');
  }

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'outlet.create',
    entity: 'outlet',
    entityId: outlet.id,
    hotelId,
    meta: { code: outlet.code, outlet_type: outlet.outlet_type },
  });
  return outlet;
}

export async function updateOutlet(hotelId, id, data, actor) {
  const existing = await ensureOutlet({ query }, hotelId, id);
  if (data.charge_code_id) {
    const { rowCount } = await query(
      `SELECT 1 FROM charge_codes WHERE id = $1 AND hotel_id = $2`,
      [data.charge_code_id, hotelId]
    );
    if (rowCount === 0) throw new AppError(400, 'Charge code does not belong to this hotel');
  }

  let outlet;
  try {
    const { rows } = await query(
      `UPDATE outlets
       SET code = $3, name = $4, outlet_type = $5, charge_code_id = $6,
           tax_applies_to = $7, opening_hours = $8::jsonb, is_active = $9
       WHERE id = $1 AND hotel_id = $2
       RETURNING id, hotel_id, code, name, outlet_type, charge_code_id, tax_applies_to, opening_hours, is_active`,
      [
        id,
        hotelId,
        data.code ?? existing.code,
        data.name ?? existing.name,
        data.outlet_type ?? existing.outlet_type,
        data.charge_code_id !== undefined ? data.charge_code_id : existing.charge_code_id,
        data.tax_applies_to ?? existing.tax_applies_to,
        data.opening_hours !== undefined
          ? (data.opening_hours ? JSON.stringify(data.opening_hours) : null)
          : (existing.opening_hours ? JSON.stringify(existing.opening_hours) : null),
        data.is_active ?? existing.is_active,
      ]
    );
    outlet = rows[0];
  } catch (err) {
    mapUnique(err, 'Outlet code already exists for this hotel');
  }

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'outlet.update',
    entity: 'outlet',
    entityId: id,
    hotelId,
    meta: { updatedFields: Object.keys(data) },
  });
  return outlet;
}

export async function listStations(hotelId, outletId) {
  await ensureOutlet({ query }, hotelId, outletId);
  const { rows } = await query(
    `SELECT id, outlet_id, name, printer_ref FROM kitchen_stations WHERE outlet_id = $1 ORDER BY name ASC`,
    [outletId]
  );
  return rows;
}

export async function createStation(hotelId, outletId, data, actor) {
  await ensureOutlet({ query }, hotelId, outletId);
  const { rows } = await query(
    `INSERT INTO kitchen_stations (outlet_id, name, printer_ref)
     VALUES ($1, $2, $3)
     RETURNING id, outlet_id, name, printer_ref`,
    [outletId, data.name, data.printer_ref ?? null]
  );
  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'kitchen_station.create',
    entity: 'kitchen_station',
    entityId: rows[0].id,
    hotelId,
    meta: { outlet_id: outletId, name: data.name },
  });
  return rows[0];
}

export async function getOutletMenu(hotelId, outletId) {
  const cacheKey = `hotel:${hotelId}:menu:${outletId}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const outlet = await ensureOutlet({ query }, hotelId, outletId);
  const [{ rows: categories }, { rows: items }, { rows: modGroups }, { rows: modifiers }, { rows: links }] =
    await Promise.all([
      query(
        `SELECT id, outlet_id, name, sort_order FROM menu_categories WHERE outlet_id = $1 ORDER BY sort_order, name`,
        [outletId]
      ),
      query(
        `SELECT id, outlet_id, category_id, station_id, code, name, description, price,
                dietary_tags, prep_minutes, is_available, sort_order
         FROM menu_items
         WHERE outlet_id = $1 AND deleted_at IS NULL
         ORDER BY sort_order, name`,
        [outletId]
      ),
      query(
        `SELECT id, outlet_id, name, min_select, max_select
         FROM modifier_groups WHERE outlet_id = $1 ORDER BY name`,
        [outletId]
      ),
      query(
        `SELECT m.id, m.group_id, m.name, m.price_delta
         FROM modifiers m
         JOIN modifier_groups mg ON mg.id = m.group_id
         WHERE mg.outlet_id = $1
         ORDER BY m.name`,
        [outletId]
      ),
      query(
        `SELECT l.item_id, l.group_id
         FROM menu_item_modifier_groups l
         JOIN menu_items mi ON mi.id = l.item_id
         WHERE mi.outlet_id = $1 AND mi.deleted_at IS NULL`,
        [outletId]
      ),
    ]);

  const modsByGroup = new Map();
  for (const m of modifiers) {
    const arr = modsByGroup.get(m.group_id) ?? [];
    arr.push(m);
    modsByGroup.set(m.group_id, arr);
  }
  const enrichedGroups = modGroups.map((g) => ({ ...g, modifiers: modsByGroup.get(g.id) ?? [] }));
  const groupsByItem = new Map();
  for (const l of links) {
    const arr = groupsByItem.get(l.item_id) ?? [];
    const g = enrichedGroups.find((x) => x.id === l.group_id);
    if (g) arr.push(g);
    groupsByItem.set(l.item_id, arr);
  }

  const payload = {
    outlet,
    categories,
    items: items.map((it) => ({ ...it, modifier_groups: groupsByItem.get(it.id) ?? [] })),
    modifier_groups: enrichedGroups,
  };
  cache.set(cacheKey, payload);
  return payload;
}

export async function createMenuCategory(hotelId, outletId, data, actor) {
  await ensureOutlet({ query }, hotelId, outletId);
  const { rows } = await query(
    `INSERT INTO menu_categories (outlet_id, name, sort_order)
     VALUES ($1, $2, $3)
     RETURNING id, outlet_id, name, sort_order`,
    [outletId, data.name, data.sort_order]
  );
  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'menu_category.create',
    entity: 'menu_category',
    entityId: rows[0].id,
    hotelId,
    meta: { outlet_id: outletId, name: data.name },
  });
  return rows[0];
}

export async function createMenuItem(hotelId, outletId, data, actor) {
  await ensureOutlet({ query }, hotelId, outletId);
  if (data.category_id) {
    const { rowCount } = await query(
      `SELECT 1 FROM menu_categories WHERE id = $1 AND outlet_id = $2`,
      [data.category_id, outletId]
    );
    if (rowCount === 0) throw new AppError(400, 'Category does not belong to this outlet');
  }
  if (data.station_id) {
    const { rowCount } = await query(
      `SELECT 1 FROM kitchen_stations WHERE id = $1 AND outlet_id = $2`,
      [data.station_id, outletId]
    );
    if (rowCount === 0) throw new AppError(400, 'Kitchen station does not belong to this outlet');
  }

  let item;
  try {
    const { rows } = await query(
      `INSERT INTO menu_items (
         outlet_id, category_id, station_id, code, name, description, price,
         dietary_tags, prep_minutes, is_available, sort_order
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::text[],$9,$10,$11)
       RETURNING id, outlet_id, category_id, station_id, code, name, description,
                 price, dietary_tags, prep_minutes, is_available, sort_order`,
      [
        outletId,
        data.category_id ?? null,
        data.station_id ?? null,
        data.code,
        data.name,
        data.description ?? null,
        round2(data.price),
        data.dietary_tags,
        data.prep_minutes ?? null,
        data.is_available,
        data.sort_order,
      ]
    );
    item = rows[0];
  } catch (err) {
    mapUnique(err, 'Menu item code already exists in this outlet');
  }

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'menu_item.create',
    entity: 'menu_item',
    entityId: item.id,
    hotelId,
    meta: { outlet_id: outletId, code: item.code, price: item.price },
  });
  return item;
}

export async function updateMenuItem(hotelId, outletId, itemId, data, actor) {
  await ensureOutlet({ query }, hotelId, outletId);
  const { rows: existingRows } = await query(
    `SELECT id, outlet_id, category_id, station_id, code, name, description,
            price, dietary_tags, prep_minutes, is_available, sort_order
     FROM menu_items WHERE id = $1 AND outlet_id = $2 AND deleted_at IS NULL`,
    [itemId, outletId]
  );
  const existing = existingRows[0];
  if (!existing) throw new AppError(404, 'Menu item not found');

  if (data.category_id) {
    const { rowCount } = await query(
      `SELECT 1 FROM menu_categories WHERE id = $1 AND outlet_id = $2`,
      [data.category_id, outletId]
    );
    if (rowCount === 0) throw new AppError(400, 'Category does not belong to this outlet');
  }
  if (data.station_id) {
    const { rowCount } = await query(
      `SELECT 1 FROM kitchen_stations WHERE id = $1 AND outlet_id = $2`,
      [data.station_id, outletId]
    );
    if (rowCount === 0) throw new AppError(400, 'Kitchen station does not belong to this outlet');
  }

  let item;
  try {
    const { rows } = await query(
      `UPDATE menu_items
       SET category_id = $3, station_id = $4, code = $5, name = $6, description = $7,
           price = $8, dietary_tags = $9::text[], prep_minutes = $10, is_available = $11, sort_order = $12
       WHERE id = $1 AND outlet_id = $2
       RETURNING id, outlet_id, category_id, station_id, code, name, description,
                 price, dietary_tags, prep_minutes, is_available, sort_order`,
      [
        itemId,
        outletId,
        data.category_id !== undefined ? data.category_id : existing.category_id,
        data.station_id !== undefined ? data.station_id : existing.station_id,
        data.code ?? existing.code,
        data.name ?? existing.name,
        data.description !== undefined ? data.description : existing.description,
        data.price !== undefined ? round2(data.price) : existing.price,
        data.dietary_tags ?? existing.dietary_tags,
        data.prep_minutes !== undefined ? data.prep_minutes : existing.prep_minutes,
        data.is_available ?? existing.is_available,
        data.sort_order ?? existing.sort_order,
      ]
    );
    item = rows[0];
  } catch (err) {
    mapUnique(err, 'Menu item code already exists in this outlet');
  }

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'menu_item.update',
    entity: 'menu_item',
    entityId: itemId,
    hotelId,
    meta: { updatedFields: Object.keys(data) },
  });
  return item;
}

export async function deleteMenuItem(hotelId, outletId, itemId, actor) {
  await ensureOutlet({ query }, hotelId, outletId);
  const { rowCount } = await query(
    `UPDATE menu_items SET deleted_at = NOW(), is_available = FALSE
     WHERE id = $1 AND outlet_id = $2 AND deleted_at IS NULL`,
    [itemId, outletId]
  );
  if (rowCount === 0) throw new AppError(404, 'Menu item not found');
  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'menu_item.delete',
    entity: 'menu_item',
    entityId: itemId,
    hotelId,
  });
}

export async function createModifierGroup(hotelId, outletId, data, actor) {
  await ensureOutlet({ query }, hotelId, outletId);
  const { rows } = await query(
    `INSERT INTO modifier_groups (outlet_id, name, min_select, max_select)
     VALUES ($1, $2, $3, $4)
     RETURNING id, outlet_id, name, min_select, max_select`,
    [outletId, data.name, data.min_select, data.max_select]
  );
  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'modifier_group.create',
    entity: 'modifier_group',
    entityId: rows[0].id,
    hotelId,
    meta: { outlet_id: outletId, name: data.name },
  });
  return rows[0];
}

export async function createModifier(hotelId, outletId, groupId, data, actor) {
  await ensureOutlet({ query }, hotelId, outletId);
  const { rowCount } = await query(
    `SELECT 1 FROM modifier_groups WHERE id = $1 AND outlet_id = $2`,
    [groupId, outletId]
  );
  if (rowCount === 0) throw new AppError(404, 'Modifier group not found in this outlet');

  const { rows } = await query(
    `INSERT INTO modifiers (group_id, name, price_delta)
     VALUES ($1, $2, $3)
     RETURNING id, group_id, name, price_delta`,
    [groupId, data.name, round2(data.price_delta)]
  );
  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'modifier.create',
    entity: 'modifier',
    entityId: rows[0].id,
    hotelId,
    meta: { group_id: groupId, name: data.name },
  });
  return rows[0];
}

export async function setItemModifierGroups(hotelId, outletId, itemId, groupIds, actor) {
  await ensureOutlet({ query }, hotelId, outletId);
  await tx(async (client) => {
    const { rowCount: itemOk } = await client.query(
      `SELECT 1 FROM menu_items WHERE id = $1 AND outlet_id = $2 AND deleted_at IS NULL`,
      [itemId, outletId]
    );
    if (itemOk === 0) throw new AppError(404, 'Menu item not found');

    const uniqueIds = [...new Set(groupIds)];
    if (uniqueIds.length > 0) {
      const { rowCount } = await client.query(
        `SELECT 1 FROM modifier_groups WHERE outlet_id = $1 AND id = ANY($2::uuid[])`,
        [outletId, uniqueIds]
      );
      if (rowCount !== uniqueIds.length) {
        throw new AppError(400, 'One or more modifier groups do not belong to this outlet');
      }
    }

    await client.query(`DELETE FROM menu_item_modifier_groups WHERE item_id = $1`, [itemId]);
    if (uniqueIds.length > 0) {
      const vals = uniqueIds.map((_id, i) => `($1, $${i + 2})`).join(',');
      await client.query(
        `INSERT INTO menu_item_modifier_groups (item_id, group_id) VALUES ${vals}`,
        [itemId, ...uniqueIds]
      );
    }
  });
  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'menu_item.modifier_groups_set',
    entity: 'menu_item',
    entityId: itemId,
    hotelId,
    meta: { group_ids: groupIds },
  });
  return { item_id: itemId, group_ids: [...new Set(groupIds)] };
}

export async function listTables(hotelId, outletId) {
  await ensureOutlet({ query }, hotelId, outletId);
  const { rows } = await query(
    `SELECT dt.id, dt.outlet_id, dt.table_no, dt.seats, dt.section,
            o.id AS open_order_id, o.order_no AS open_order_no, o.status AS open_order_status
     FROM dining_tables dt
     LEFT JOIN pos_orders o
       ON o.table_id = dt.id AND o.order_type = 'dine_in' AND o.status IN ('open','billed')
     WHERE dt.outlet_id = $1
     ORDER BY dt.section NULLS FIRST, dt.table_no ASC`,
    [outletId]
  );
  return rows;
}

export async function createTable(hotelId, outletId, data, actor) {
  await ensureOutlet({ query }, hotelId, outletId);
  let table;
  try {
    const { rows } = await query(
      `INSERT INTO dining_tables (outlet_id, table_no, seats, section)
       VALUES ($1, $2, $3, $4)
       RETURNING id, outlet_id, table_no, seats, section`,
      [outletId, data.table_no, data.seats, data.section ?? null]
    );
    table = rows[0];
  } catch (err) {
    mapUnique(err, 'Table number already exists in this outlet');
  }
  await writeAuditLog({
    actorId: actor.id,
    action: 'dining_table.create',
    entity: 'dining_table',
    entityId: table.id,
    hotelId,
    meta: { outlet_id: outletId, table_no: table.table_no },
  });
  return table;
}

export async function updateTable(hotelId, id, data, actor) {
  const { rows: existingRows } = await query(
    `SELECT dt.id, dt.outlet_id, dt.table_no, dt.seats, dt.section
     FROM dining_tables dt
     JOIN outlets o ON o.id = dt.outlet_id
     WHERE dt.id = $1 AND o.hotel_id = $2`,
    [id, hotelId]
  );
  const existing = existingRows[0];
  if (!existing) throw new AppError(404, 'Dining table not found');

  let table;
  try {
    const { rows } = await query(
      `UPDATE dining_tables
       SET table_no = $2, seats = $3, section = $4
       WHERE id = $1
       RETURNING id, outlet_id, table_no, seats, section`,
      [id, data.table_no ?? existing.table_no, data.seats ?? existing.seats, data.section !== undefined ? data.section : existing.section]
    );
    table = rows[0];
  } catch (err) {
    mapUnique(err, 'Table number already exists in this outlet');
  }
  await writeAuditLog({
    actorId: actor.id,
    action: 'dining_table.update',
    entity: 'dining_table',
    entityId: id,
    hotelId,
    meta: { updatedFields: Object.keys(data) },
  });
  return table;
}

// ==================== POS ORDERS ====================

export async function listOrders(hotelId, { outletId, status, businessDate, stayId } = {}) {
  await ensureHotel({ query }, hotelId);
  const conditions = ['hotel_id = $1'];
  const params = [hotelId];
  if (outletId) {
    params.push(outletId);
    conditions.push(`outlet_id = $${params.length}`);
  }
  if (status) {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }
  if (businessDate) {
    params.push(businessDate);
    conditions.push(`business_date = $${params.length}::date`);
  }
  if (stayId) {
    params.push(stayId);
    conditions.push(`stay_id = $${params.length}`);
  }

  const { rows } = await query(
    `SELECT ${ORDER_COLUMNS} FROM pos_orders WHERE ${conditions.join(' AND ')} ORDER BY opened_at DESC LIMIT 200`,
    params
  );
  return rows;
}

export async function getOrderById(hotelId, orderId, executor = { query }) {
  const { rows } = await executor.query(
    `SELECT ${ORDER_COLUMNS} FROM pos_orders WHERE id = $1 AND hotel_id = $2`,
    [orderId, hotelId]
  );
  const order = rows[0];
  if (!order) throw new AppError(404, 'POS order not found');

  const [{ rows: items }, { rows: kots }, { rows: payments }] = await Promise.all([
    executor.query(
      `SELECT ${ORDER_ITEM_COLUMNS} FROM pos_order_items WHERE order_id = $1 ORDER BY id ASC`,
      [orderId]
    ),
    executor.query(
      `SELECT id, order_id, hotel_id, station_id, kot_no, status, created_at, ready_at
       FROM kots WHERE order_id = $1 ORDER BY created_at ASC`,
      [orderId]
    ),
    executor.query(
      `SELECT id, method, kind, amount, currency_code, status, created_at
       FROM payments WHERE pos_order_id = $1 ORDER BY created_at ASC`,
      [orderId]
    ),
  ]);

  return { ...order, items, kots, payments };
}

export async function createOrder(hotelId, data, actor) {
  let order;
  try {
    order = await tx(async (client) => {
      await ensureHotel(client, hotelId);
      await ensureOutlet(client, hotelId, data.outlet_id);

      if (data.table_id) {
        await ensureTableInOutlet(client, data.outlet_id, data.table_id);
      }

      let roomId = data.room_id ?? null;
      let guestId = data.guest_id ?? null;
      if (data.stay_id) {
        const { rows: stayRows } = await client.query(
          `SELECT s.id, s.room_id, r.guest_id, s.status
           FROM stays s
           JOIN reservations r ON r.id = s.reservation_id
           WHERE s.id = $1 AND s.hotel_id = $2`,
          [data.stay_id, hotelId]
        );
        const stay = stayRows[0];
        if (!stay || stay.status !== 'in_house') {
          throw new AppError(400, 'Active in-house stay not found in this hotel');
        }
        roomId = stay.room_id;
        guestId = guestId ?? stay.guest_id;
      }

      const businessDate = await getOrInitBusinessDate(client, hotelId);
      const seq = await nextDocumentNumber(client, hotelId, 'POS', businessDate);
      const orderNo = formatDocumentNumber('POS', businessDate, seq);

      const { rows } = await client.query(
        `INSERT INTO pos_orders (
           hotel_id, outlet_id, order_no, order_type, table_id, stay_id, room_id, guest_id,
           covers, status, business_date, server_id, notes
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'open',$10::date,$11,$12)
         RETURNING ${ORDER_COLUMNS}`,
        [
          hotelId,
          data.outlet_id,
          orderNo,
          data.order_type,
          data.table_id ?? null,
          data.stay_id ?? null,
          roomId,
          guestId,
          data.covers,
          businessDate,
          actor.id,
          data.notes ?? null,
        ]
      );
      return rows[0];
    });
  } catch (err) {
    mapUnique(err, 'Table already has an open order');
  }

  await writeAuditLog({
    actorId: actor.id,
    action: 'pos_order.create',
    entity: 'pos_order',
    entityId: order.id,
    hotelId,
    meta: { order_no: order.order_no, outlet_id: order.outlet_id, order_type: order.order_type },
  });
  return order;
}

export async function addOrderItem(hotelId, orderId, data, actor) {
  const result = await tx(async (client) => {
    const { rows: orderRows } = await client.query(
      `SELECT ${ORDER_COLUMNS} FROM pos_orders WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [orderId, hotelId]
    );
    const order = orderRows[0];
    if (!order) throw new AppError(404, 'POS order not found');
    if (order.status !== 'open') {
      throw new AppError(409, `Cannot add items when order status is '${order.status}'`);
    }

    const { rows: itemRows } = await client.query(
      `SELECT id, name, price, is_available, deleted_at
       FROM menu_items WHERE id = $1 AND outlet_id = $2`,
      [data.menu_item_id, order.outlet_id]
    );
    const menuItem = itemRows[0];
    if (!menuItem || menuItem.deleted_at) {
      throw new AppError(404, 'Menu item not found in this outlet');
    }
    if (!menuItem.is_available) {
      throw new AppError(409, `Menu item '${menuItem.name}' is currently unavailable`);
    }

    // Validate modifier selections against linked modifier groups.
    const { rows: groups } = await client.query(
      `SELECT mg.id, mg.name, mg.min_select, mg.max_select
       FROM menu_item_modifier_groups l
       JOIN modifier_groups mg ON mg.id = l.group_id
       WHERE l.item_id = $1`,
      [menuItem.id]
    );

    const uniqueModIds = [...new Set(data.modifier_ids)];
    let selectedMods = [];
    if (uniqueModIds.length > 0) {
      const groupIds = groups.map((g) => g.id);
      if (groupIds.length === 0) {
        throw new AppError(400, 'This menu item does not accept modifiers');
      }
      const { rows: modRows } = await client.query(
        `SELECT id, group_id, name, price_delta
         FROM modifiers
         WHERE id = ANY($1::uuid[]) AND group_id = ANY($2::uuid[])`,
        [uniqueModIds, groupIds]
      );
      if (modRows.length !== uniqueModIds.length) {
        throw new AppError(400, 'One or more modifiers are invalid for this menu item');
      }
      selectedMods = modRows.map((m) => ({
        id: m.id,
        group_id: m.group_id,
        name: m.name,
        price_delta: Number(m.price_delta),
      }));
    }

    for (const g of groups) {
      const count = selectedMods.filter((m) => m.group_id === g.id).length;
      if (count < g.min_select) {
        throw new AppError(400, `Modifier group '${g.name}' requires at least ${g.min_select} selection(s)`);
      }
      if (count > g.max_select) {
        throw new AppError(400, `Modifier group '${g.name}' allows at most ${g.max_select} selection(s)`);
      }
    }

    const { rows: inserted } = await client.query(
      `INSERT INTO pos_order_items (
         order_id, menu_item_id, name_snapshot, quantity, unit_price, modifiers, notes, status
       )
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,'new')
       RETURNING ${ORDER_ITEM_COLUMNS}`,
      [
        orderId,
        menuItem.id,
        menuItem.name,
        data.quantity,
        round2(menuItem.price),
        JSON.stringify(selectedMods.map(({ id, name, price_delta }) => ({ id, name, price_delta }))),
        data.notes ?? null,
      ]
    );

    const { rows: allItems } = await client.query(
      `SELECT ${ORDER_ITEM_COLUMNS} FROM pos_order_items WHERE order_id = $1`,
      [orderId]
    );
    const subtotal = computeOrderSubtotal(allItems);
    await client.query(`UPDATE pos_orders SET subtotal = $2 WHERE id = $1`, [orderId, subtotal]);

    return { item: inserted[0], subtotal };
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'pos_order.item_add',
    entity: 'pos_order',
    entityId: orderId,
    hotelId,
    meta: { item_id: result.item.id, menu_item_id: data.menu_item_id, quantity: data.quantity },
  });
  return result;
}

export async function updateOrderItem(hotelId, orderId, itemId, data, actor) {
  const result = await tx(async (client) => {
    const { rows: orderRows } = await client.query(
      `SELECT status FROM pos_orders WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [orderId, hotelId]
    );
    if (orderRows.length === 0) throw new AppError(404, 'POS order not found');
    if (orderRows[0].status !== 'open') throw new AppError(409, 'Order is not open');

    const { rows: curRows } = await client.query(
      `SELECT ${ORDER_ITEM_COLUMNS} FROM pos_order_items WHERE id = $1 AND order_id = $2 FOR UPDATE`,
      [itemId, orderId]
    );
    const cur = curRows[0];
    if (!cur) throw new AppError(404, 'Order item not found');
    if (cur.status !== 'new') {
      throw new AppError(409, 'Only unsent items can be edited; void sent items instead');
    }

    const { rows } = await client.query(
      `UPDATE pos_order_items
       SET quantity = $3, notes = $4
       WHERE id = $1 AND order_id = $2
       RETURNING ${ORDER_ITEM_COLUMNS}`,
      [itemId, orderId, data.quantity ?? cur.quantity, data.notes !== undefined ? data.notes : cur.notes]
    );

    const { rows: allItems } = await client.query(
      `SELECT ${ORDER_ITEM_COLUMNS} FROM pos_order_items WHERE order_id = $1`,
      [orderId]
    );
    const subtotal = computeOrderSubtotal(allItems);
    await client.query(`UPDATE pos_orders SET subtotal = $2 WHERE id = $1`, [orderId, subtotal]);
    return { item: rows[0], subtotal };
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'pos_order.item_update',
    entity: 'pos_order',
    entityId: orderId,
    hotelId,
    meta: { item_id: itemId },
  });
  return result;
}

export async function sendOrderToKitchen(hotelId, orderId, actor) {
  const result = await tx(async (client) => {
    const { rows: orderRows } = await client.query(
      `SELECT ${ORDER_COLUMNS} FROM pos_orders WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [orderId, hotelId]
    );
    const order = orderRows[0];
    if (!order) throw new AppError(404, 'POS order not found');
    if (order.status !== 'open' && order.status !== 'billed') {
      throw new AppError(409, `Cannot send KOT when order status is '${order.status}'`);
    }

    const { rows: newItems } = await client.query(
      `SELECT poi.id, poi.menu_item_id, poi.quantity, mi.station_id
       FROM pos_order_items poi
       JOIN menu_items mi ON mi.id = poi.menu_item_id
       WHERE poi.order_id = $1 AND poi.status = 'new'
       FOR UPDATE OF poi`,
      [orderId]
    );
    if (newItems.length === 0) {
      throw new AppError(409, 'No unsent items to send to kitchen');
    }

    const groups = new Map();
    for (const item of newItems) {
      const key = item.station_id ?? '__none__';
      const arr = groups.get(key) ?? [];
      arr.push(item);
      groups.set(key, arr);
    }

    const createdKots = [];
    for (const [key, groupItems] of groups.entries()) {
      const stationId = key === '__none__' ? null : key;
      const seq = await nextDocumentNumber(client, hotelId, 'KOT', order.business_date);
      const kotNo = formatDocumentNumber('KOT', order.business_date, seq);
      const { rows: kotRows } = await client.query(
        `INSERT INTO kots (order_id, hotel_id, station_id, kot_no, status)
         VALUES ($1, $2, $3, $4, 'pending')
         RETURNING id, order_id, hotel_id, station_id, kot_no, status, created_at`,
        [orderId, hotelId, stationId, kotNo]
      );
      const kot = kotRows[0];
      const itemIds = groupItems.map((i) => i.id);
      await client.query(
        `UPDATE pos_order_items SET status = 'sent', kot_id = $2 WHERE id = ANY($1::uuid[])`,
        [itemIds, kot.id]
      );
      createdKots.push({ ...kot, item_ids: itemIds });
    }

    await enqueueOutboxEvent(client, {
      hotelId,
      eventType: 'pos.item_sold',
      payload: {
        order_id: orderId,
        outlet_id: order.outlet_id,
        business_date: order.business_date,
        items: newItems.map((i) => ({ menu_item_id: i.menu_item_id, quantity: Number(i.quantity) })),
      },
    });

    return { kots: createdKots };
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'pos_order.send_kot',
    entity: 'pos_order',
    entityId: orderId,
    hotelId,
    meta: { kot_count: result.kots.length },
  });
  return result;
}

export async function voidOrderItem(hotelId, orderId, itemId, { reason }, actor) {
  const result = await tx(async (client) => {
    const { rows: orderRows } = await client.query(
      `SELECT ${ORDER_COLUMNS} FROM pos_orders WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [orderId, hotelId]
    );
    const order = orderRows[0];
    if (!order) throw new AppError(404, 'POS order not found');
    if (order.status !== 'open' && order.status !== 'billed') {
      throw new AppError(409, `Cannot void items on order with status '${order.status}'`);
    }

    const { rows: itemRows } = await client.query(
      `SELECT ${ORDER_ITEM_COLUMNS} FROM pos_order_items WHERE id = $1 AND order_id = $2 FOR UPDATE`,
      [itemId, orderId]
    );
    const item = itemRows[0];
    if (!item) throw new AppError(404, 'Order item not found');
    if (item.status === 'void') throw new AppError(409, 'Item is already voided');

    const { rows: updatedRows } = await client.query(
      `UPDATE pos_order_items
       SET status = 'void', void_reason = $3, voided_by = $4
       WHERE id = $1 AND order_id = $2
       RETURNING ${ORDER_ITEM_COLUMNS}`,
      [itemId, orderId, reason, actor.id]
    );

    let kotCancelled = false;
    if (item.kot_id) {
      const { rowCount: remaining } = await client.query(
        `SELECT 1 FROM pos_order_items WHERE kot_id = $1 AND status <> 'void' LIMIT 1`,
        [item.kot_id]
      );
      if (remaining === 0) {
        await client.query(
          `UPDATE kots SET status = 'cancelled' WHERE id = $1 AND status <> 'served'`,
          [item.kot_id]
        );
        kotCancelled = true;
      }
    }

    const { rows: allItems } = await client.query(
      `SELECT ${ORDER_ITEM_COLUMNS} FROM pos_order_items WHERE order_id = $1`,
      [orderId]
    );
    const subtotal = computeOrderSubtotal(allItems);
    await client.query(`UPDATE pos_orders SET subtotal = $2 WHERE id = $1`, [orderId, subtotal]);

    return { item: updatedRows[0], kot_cancelled: kotCancelled, subtotal };
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'pos_order.item_void',
    entity: 'pos_order',
    entityId: orderId,
    hotelId,
    meta: { item_id: itemId, reason, kot_cancelled: result.kot_cancelled },
  });
  return result;
}

export async function applyDiscount(hotelId, orderId, data, actor) {
  const result = await tx(async (client) => {
    const { rows: orderRows } = await client.query(
      `SELECT ${ORDER_COLUMNS} FROM pos_orders WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [orderId, hotelId]
    );
    const order = orderRows[0];
    if (!order) throw new AppError(404, 'POS order not found');
    if (order.status !== 'open' && order.status !== 'billed') {
      throw new AppError(409, `Cannot discount order with status '${order.status}'`);
    }

    const { rows: items } = await client.query(
      `SELECT ${ORDER_ITEM_COLUMNS} FROM pos_order_items WHERE order_id = $1`,
      [orderId]
    );
    const subtotal = computeOrderSubtotal(items);
    const discountAmount =
      data.percent !== undefined
        ? round2(subtotal * (data.percent / 100))
        : Math.min(round2(data.amount), subtotal);

    const updatedNotes = [order.notes, `Discount: ${data.reason}`].filter(Boolean).join(' | ');
    const { rows: updated } = await client.query(
      `UPDATE pos_orders
       SET subtotal = $2, discount_amount = $3, notes = $4
       WHERE id = $1
       RETURNING ${ORDER_COLUMNS}`,
      [orderId, subtotal, discountAmount, updatedNotes]
    );

    const outlet = await ensureOutlet(client, hotelId, order.outlet_id);
    const bill = await calculateBillTotals(client, hotelId, updated[0], outlet, items);
    await client.query(
      `UPDATE pos_orders SET tax_amount = $2, total = $3 WHERE id = $1`,
      [orderId, bill.taxTotal, bill.total]
    );
    return { ...updated[0], tax_amount: bill.taxTotal, total: bill.total, tax_lines: bill.taxLines };
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'pos_order.discount',
    entity: 'pos_order',
    entityId: orderId,
    hotelId,
    meta: { discount_amount: result.discount_amount, reason: data.reason },
  });
  return result;
}

export async function generateBill(hotelId, orderId, actor) {
  const result = await tx(async (client) => {
    const { rows: orderRows } = await client.query(
      `SELECT ${ORDER_COLUMNS} FROM pos_orders WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [orderId, hotelId]
    );
    const order = orderRows[0];
    if (!order) throw new AppError(404, 'POS order not found');
    if (order.status !== 'open' && order.status !== 'billed') {
      throw new AppError(409, `Cannot bill order with status '${order.status}'`);
    }

    const outlet = await ensureOutlet(client, hotelId, order.outlet_id);
    const { rows: items } = await client.query(
      `SELECT ${ORDER_ITEM_COLUMNS} FROM pos_order_items WHERE order_id = $1 ORDER BY id ASC`,
      [orderId]
    );
    const bill = await calculateBillTotals(client, hotelId, order, outlet, items);

    const { rows: updated } = await client.query(
      `UPDATE pos_orders
       SET subtotal = $2, discount_amount = $3, tax_amount = $4, total = $5, status = 'billed'
       WHERE id = $1
       RETURNING ${ORDER_COLUMNS}`,
      [orderId, bill.subtotal, bill.discount, bill.taxTotal, bill.total]
    );

    return { order: updated[0], items, tax_lines: bill.taxLines };
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'pos_order.bill',
    entity: 'pos_order',
    entityId: orderId,
    hotelId,
    meta: { total: result.order.total, tax_amount: result.order.tax_amount },
  });
  return result;
}

export async function settleOrder(hotelId, orderId, data, actor) {
  const bill = await generateBill(hotelId, orderId, actor);
  if (Number(bill.order.total) <= 0) {
    const { rows } = await query(
      `UPDATE pos_orders SET status = 'paid', closed_at = NOW() WHERE id = $1 AND hotel_id = $2
       RETURNING ${ORDER_COLUMNS}`,
      [orderId, hotelId]
    );
    return { order: rows[0], payment: null };
  }

  const paymentRes = await createPayment(
    hotelId,
    {
      folio_id: null,
      reservation_id: null,
      pos_order_id: orderId,
      method: data.method,
      kind: 'payment',
      amount: Number(bill.order.total),
      gateway: data.gateway,
      card_brand: data.card_brand,
      card_last4: data.card_last4,
    },
    actor,
    data.idempotency_key ?? null
  );

  const isCaptured = paymentRes.payment.status === 'captured';
  let updatedOrder = bill.order;
  if (isCaptured) {
    const { rows } = await query(
      `UPDATE pos_orders SET status = 'paid', closed_at = NOW() WHERE id = $1 AND hotel_id = $2
       RETURNING ${ORDER_COLUMNS}`,
      [orderId, hotelId]
    );
    updatedOrder = rows[0];
  }

  await writeAuditLog({
    actorId: actor.id,
    action: 'pos_order.settle',
    entity: 'pos_order',
    entityId: orderId,
    hotelId,
    meta: { payment_id: paymentRes.payment.id, method: data.method, status: updatedOrder.status },
  });
  return { order: updatedOrder, payment: paymentRes.payment, checkoutUrl: paymentRes.checkoutUrl ?? null };
}

export async function chargeOrderToRoom(hotelId, orderId, { stay_id }, actor) {
  const result = await tx(async (client) => {
    const { rows: orderRows } = await client.query(
      `SELECT ${ORDER_COLUMNS} FROM pos_orders WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [orderId, hotelId]
    );
    const order = orderRows[0];
    if (!order) throw new AppError(404, 'POS order not found');

    // Idempotent retry: return existing posted order without charging folio twice.
    if (order.status === 'posted_to_room') {
      const { rows: existingTxn } = await client.query(
        `SELECT id, folio_id, amount FROM folio_transactions
         WHERE folio_id = $1 AND source = 'pos' AND source_ref = $2 LIMIT 1`,
        [order.folio_id, orderId]
      );
      return { order, folio_entry: existingTxn[0] ?? null, replayed: true };
    }
    if (order.status !== 'open' && order.status !== 'billed') {
      throw new AppError(409, `Cannot charge order to room when status is '${order.status}'`);
    }

    const { rows: stayRows } = await client.query(
      `SELECT s.id, s.reservation_id, s.room_id, r.guest_id, s.status, h.code AS hotel_code, h.currency_code
       FROM stays s
       JOIN reservations r ON r.id = s.reservation_id
       JOIN hotels h ON h.id = s.hotel_id
       WHERE s.id = $1 AND s.hotel_id = $2`,
      [stay_id, hotelId]
    );
    const stay = stayRows[0];
    if (!stay || stay.status !== 'in_house') {
      throw new AppError(404, 'In-house stay not found in this hotel');
    }

    const outlet = await ensureOutlet(client, hotelId, order.outlet_id);
    const { rows: items } = await client.query(
      `SELECT ${ORDER_ITEM_COLUMNS} FROM pos_order_items WHERE order_id = $1`,
      [orderId]
    );
    const bill = await calculateBillTotals(client, hotelId, order, outlet, items);

    let folio;
    const { rows: folioRows } = await client.query(
      `SELECT id, balance FROM folios WHERE stay_id = $1 AND hotel_id = $2 AND status = 'open' ORDER BY created_at ASC LIMIT 1 FOR UPDATE`,
      [stay_id, hotelId]
    );
    if (folioRows[0]) {
      folio = folioRows[0];
    } else {
      const { rows: newFolioRows } = await client.query(
        `INSERT INTO folios (hotel_id, folio_no, folio_type, reservation_id, stay_id, guest_id, currency_code, status, balance)
         VALUES ($1,$2,'guest',$3,$4,$5,$6,'open',0)
         RETURNING id, balance`,
        [hotelId, generateFolioNo(stay.hotel_code), stay.reservation_id, stay_id, stay.guest_id, stay.currency_code]
      );
      folio = newFolioRows[0];
    }

    await ensureStarterChargeCodes(client, hotelId);
    const chargeCodeId =
      outlet.charge_code_id ?? (await getChargeCodeByCode(client, hotelId, 'FOOD'))?.id;
    if (!chargeCodeId) throw new AppError(400, 'No charge code configured for outlet');

    const { rows: txnRows } = await client.query(
      `INSERT INTO folio_transactions (
         folio_id, hotel_id, business_date, charge_code_id, txn_type,
         description, quantity, amount, source, source_ref, created_by
       )
       VALUES ($1,$2,$3::date,$4,'charge',$5,1,$6,'pos',$7,$8)
       ON CONFLICT (folio_id, source, source_ref) WHERE source = 'pos' AND source_ref IS NOT NULL DO NOTHING
       RETURNING id, folio_id, amount`,
      [
        folio.id,
        hotelId,
        order.business_date,
        chargeCodeId,
        `POS Order ${order.order_no} (${outlet.name})`,
        bill.taxableAmount,
        orderId,
        actor.id,
      ]
    );

    const taxCode = (await getChargeCodeByCode(client, hotelId, 'ROOM_TAX'))?.id ?? chargeCodeId;
    if (txnRows[0]) {
      for (const line of bill.taxLines) {
        await client.query(
          `INSERT INTO folio_transactions (
             folio_id, hotel_id, business_date, charge_code_id, txn_type,
             description, quantity, amount, parent_txn_id, tax_rule_snapshot, source, created_by
           )
           VALUES ($1,$2,$3::date,$4,'tax',$5,1,$6,$7,$8::jsonb,'pos',$9)`,
          [
            folio.id,
            hotelId,
            order.business_date,
            taxCode,
            `${line.name} (${line.rate_percent}%)`,
            line.is_inclusive ? 0 : line.amount,
            txnRows[0].id,
            JSON.stringify(line),
            actor.id,
          ]
        );
      }

      await client.query(
        `UPDATE folios SET balance = balance + $2 WHERE id = $1`,
        [folio.id, bill.total]
      );
    }

    const { rows: updatedOrder } = await client.query(
      `UPDATE pos_orders
       SET status = 'posted_to_room', stay_id = $2, room_id = $3, guest_id = $4,
           folio_id = $5, subtotal = $6, discount_amount = $7, tax_amount = $8,
           total = $9, closed_at = NOW()
       WHERE id = $1
       RETURNING ${ORDER_COLUMNS}`,
      [
        orderId,
        stay_id,
        stay.room_id,
        stay.guest_id,
        folio.id,
        bill.subtotal,
        bill.discount,
        bill.taxTotal,
        bill.total,
      ]
    );

    return { order: updatedOrder[0], folio_entry: txnRows[0] ?? null, replayed: !txnRows[0] };
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'pos_order.charge_to_room',
    entity: 'pos_order',
    entityId: orderId,
    hotelId,
    meta: { stay_id, folio_id: result.order.folio_id, total: result.order.total, replayed: result.replayed },
  });
  return result;
}

export async function splitOrder(hotelId, orderId, { item_ids, covers }, actor) {
  const result = await tx(async (client) => {
    const { rows: orderRows } = await client.query(
      `SELECT ${ORDER_COLUMNS} FROM pos_orders WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [orderId, hotelId]
    );
    const parent = orderRows[0];
    if (!parent) throw new AppError(404, 'POS order not found');
    if (parent.status !== 'open' && parent.status !== 'billed') {
      throw new AppError(409, `Cannot split order with status '${parent.status}'`);
    }

    const uniqueIds = [...new Set(item_ids)];
    const { rows: moveItems } = await client.query(
      `SELECT id FROM pos_order_items WHERE order_id = $1 AND id = ANY($2::uuid[]) AND status <> 'void'`,
      [orderId, uniqueIds]
    );
    if (moveItems.length !== uniqueIds.length) {
      throw new AppError(400, 'One or more items are invalid or voided');
    }

    const seq = await nextDocumentNumber(client, hotelId, 'POS', parent.business_date);
    const newOrderNo = formatDocumentNumber('POS', parent.business_date, seq);
    const { rows: childRows } = await client.query(
      `INSERT INTO pos_orders (
         hotel_id, outlet_id, order_no, order_type, table_id, stay_id, room_id, guest_id,
         covers, status, business_date, server_id, notes
       )
       VALUES ($1,$2,$3,'takeaway',NULL,$4,$5,$6,$7,'open',$8::date,$9,$10)
       RETURNING ${ORDER_COLUMNS}`,
      [
        hotelId,
        parent.outlet_id,
        newOrderNo,
        parent.stay_id,
        parent.room_id,
        parent.guest_id,
        covers,
        parent.business_date,
        actor.id,
        `Split from ${parent.order_no}`,
      ]
    );
    const child = childRows[0];

    await client.query(
      `UPDATE pos_order_items SET order_id = $2 WHERE id = ANY($1::uuid[])`,
      [uniqueIds, child.id]
    );

    const [{ rows: parentItems }, { rows: childItems }] = await Promise.all([
      client.query(`SELECT ${ORDER_ITEM_COLUMNS} FROM pos_order_items WHERE order_id = $1`, [orderId]),
      client.query(`SELECT ${ORDER_ITEM_COLUMNS} FROM pos_order_items WHERE order_id = $1`, [child.id]),
    ]);

    const parentSubtotal = computeOrderSubtotal(parentItems);
    const childSubtotal = computeOrderSubtotal(childItems);
    await client.query(`UPDATE pos_orders SET subtotal = $2 WHERE id = $1`, [orderId, parentSubtotal]);
    await client.query(`UPDATE pos_orders SET subtotal = $2 WHERE id = $1`, [child.id, childSubtotal]);

    return {
      parent_order_id: orderId,
      parent_subtotal: parentSubtotal,
      new_order: { ...child, subtotal: childSubtotal },
    };
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'pos_order.split',
    entity: 'pos_order',
    entityId: orderId,
    hotelId,
    meta: { new_order_id: result.new_order.id, moved_items: item_ids.length },
  });
  return result;
}

export async function transferOrderTable(hotelId, orderId, { to_table_id }, actor) {
  let updated;
  try {
    updated = await tx(async (client) => {
      const { rows: orderRows } = await client.query(
        `SELECT ${ORDER_COLUMNS} FROM pos_orders WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
        [orderId, hotelId]
      );
      const order = orderRows[0];
      if (!order) throw new AppError(404, 'POS order not found');
      if (order.order_type !== 'dine_in' || (order.status !== 'open' && order.status !== 'billed')) {
        throw new AppError(409, 'Only open/billed dine-in orders can transfer tables');
      }
      await ensureTableInOutlet(client, order.outlet_id, to_table_id);

      const { rows } = await client.query(
        `UPDATE pos_orders SET table_id = $2 WHERE id = $1 RETURNING ${ORDER_COLUMNS}`,
        [orderId, to_table_id]
      );
      return rows[0];
    });
  } catch (err) {
    mapUnique(err, 'Target table already has an open order');
  }

  await writeAuditLog({
    actorId: actor.id,
    action: 'pos_order.transfer_table',
    entity: 'pos_order',
    entityId: orderId,
    hotelId,
    meta: { to_table_id },
  });
  return updated;
}

// ==================== KITCHEN BOARD (KOTs) ====================

export async function listKots(hotelId, { stationId, outletId, status } = {}) {
  await ensureHotel({ query }, hotelId);
  const conditions = ['k.hotel_id = $1'];
  const params = [hotelId];
  if (stationId) {
    params.push(stationId);
    conditions.push(`k.station_id = $${params.length}`);
  }
  if (outletId) {
    params.push(outletId);
    conditions.push(`o.outlet_id = $${params.length}`);
  }
  if (status) {
    params.push(status);
    conditions.push(`k.status = $${params.length}`);
  } else {
    conditions.push(`k.status IN ('pending','preparing','ready')`);
  }

  const { rows } = await query(
    `SELECT k.id, k.order_id, k.hotel_id, k.station_id, k.kot_no, k.status,
            k.created_at, k.ready_at, o.order_no, o.table_id, o.order_type,
            COALESCE(
              json_agg(
                json_build_object(
                  'id', poi.id, 'name', poi.name_snapshot,
                  'quantity', poi.quantity, 'modifiers', poi.modifiers,
                  'notes', poi.notes, 'status', poi.status
                ) ORDER BY poi.id
              ) FILTER (WHERE poi.id IS NOT NULL),
              '[]'::json
            ) AS items
     FROM kots k
     JOIN pos_orders o ON o.id = k.order_id
     LEFT JOIN pos_order_items poi ON poi.kot_id = k.id
     WHERE ${conditions.join(' AND ')}
     GROUP BY k.id, o.order_no, o.table_id, o.order_type
     ORDER BY k.created_at ASC`,
    params
  );
  return rows;
}

export async function updateKotStatus(hotelId, kotId, { status }, actor) {
  const updated = await tx(async (client) => {
    const { rows: curRows } = await client.query(
      `SELECT id, hotel_id, status FROM kots WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [kotId, hotelId]
    );
    const cur = curRows[0];
    if (!cur) throw new AppError(404, 'KOT not found');
    const allowed = KOT_TRANSITIONS[cur.status];
    if (!allowed || !allowed.has(status)) {
      throw new AppError(409, `Invalid KOT transition: ${cur.status} -> ${status}`);
    }

    const { rows } = await client.query(
      `UPDATE kots
       SET status = $2,
           ready_at = CASE WHEN $2 = 'ready' THEN NOW() ELSE ready_at END
       WHERE id = $1
       RETURNING id, order_id, hotel_id, station_id, kot_no, status, created_at, ready_at`,
      [kotId, status]
    );

    if (status === 'ready' || status === 'served') {
      await client.query(
        `UPDATE pos_order_items
         SET status = $2
         WHERE kot_id = $1 AND status <> 'void'`,
        [kotId, status]
      );
    }
    return rows[0];
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'kot.status_update',
    entity: 'kot',
    entityId: kotId,
    hotelId,
    meta: { status },
  });
  return updated;
}

// ==================== TABLE RESERVATIONS ====================

export async function listTableReservations(hotelId, { outletId, status, from, to } = {}) {
  await ensureHotel({ query }, hotelId);
  const conditions = ['hotel_id = $1'];
  const params = [hotelId];
  if (outletId) {
    params.push(outletId);
    conditions.push(`outlet_id = $${params.length}`);
  }
  if (status) {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }
  if (from) {
    params.push(from);
    conditions.push(`ends_at > $${params.length}::timestamptz`);
  }
  if (to) {
    params.push(to);
    conditions.push(`starts_at < $${params.length}::timestamptz`);
  }
  const { rows } = await query(
    `SELECT id, outlet_id, hotel_id, table_id, guest_id, contact_name, contact_phone,
            party_size, starts_at, ends_at, status, notes, created_at
     FROM table_reservations
     WHERE ${conditions.join(' AND ')}
     ORDER BY starts_at ASC`,
    params
  );
  return rows;
}

async function suggestFreeSlots(outletId, partySize, startsAt, endsAt) {
  const durationMs = new Date(endsAt).getTime() - new Date(startsAt).getTime();
  const { rows: freeTables } = await query(
    `SELECT dt.id, dt.table_no, dt.seats
     FROM dining_tables dt
     WHERE dt.outlet_id = $1
       AND dt.seats >= $2
       AND NOT EXISTS (
         SELECT 1 FROM table_reservations tr
         WHERE tr.table_id = dt.id
           AND tr.status IN ('booked','seated')
           AND tstzrange(tr.starts_at, tr.ends_at) && tstzrange($3::timestamptz, $4::timestamptz)
       )
     ORDER BY dt.seats ASC, dt.table_no ASC
     LIMIT 3`,
    [outletId, partySize, startsAt, endsAt]
  );

  const nextSlotStart = new Date(new Date(startsAt).getTime() + 60 * 60_000).toISOString();
  const nextSlotEnd = new Date(new Date(nextSlotStart).getTime() + durationMs).toISOString();
  return {
    alternative_tables: freeTables,
    suggested_slot: { starts_at: nextSlotStart, ends_at: nextSlotEnd },
  };
}

export async function createTableReservation(hotelId, data, actor) {
  await ensureHotel({ query }, hotelId);
  await ensureOutlet({ query }, hotelId, data.outlet_id);
  if (data.table_id) await ensureTableInOutlet({ query }, data.outlet_id, data.table_id);

  let row;
  try {
    const { rows } = await query(
      `INSERT INTO table_reservations (
         outlet_id, hotel_id, table_id, guest_id, contact_name, contact_phone,
         party_size, starts_at, ends_at, status, notes
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::timestamptz,$9::timestamptz,'booked',$10)
       RETURNING id, outlet_id, hotel_id, table_id, guest_id, contact_name, contact_phone,
                 party_size, starts_at, ends_at, status, notes, created_at`,
      [
        data.outlet_id,
        hotelId,
        data.table_id ?? null,
        data.guest_id ?? null,
        data.contact_name,
        data.contact_phone ?? null,
        data.party_size,
        data.starts_at,
        data.ends_at,
        data.notes ?? null,
      ]
    );
    row = rows[0];
  } catch (err) {
    if (err?.code === '23P01') {
      const suggestions = await suggestFreeSlots(data.outlet_id, data.party_size, data.starts_at, data.ends_at);
      const conflictErr = new AppError(409, 'Table is already reserved for the selected time slot');
      conflictErr.details = suggestions;
      throw conflictErr;
    }
    throw err;
  }

  await writeAuditLog({
    actorId: actor.id,
    action: 'table_reservation.create',
    entity: 'table_reservation',
    entityId: row.id,
    hotelId,
    meta: { outlet_id: data.outlet_id, table_id: data.table_id ?? null, party_size: data.party_size },
  });
  return row;
}

export async function updateTableReservation(hotelId, id, data, actor) {
  const { rows: existingRows } = await query(
    `SELECT id, outlet_id, hotel_id, table_id, guest_id, contact_name, contact_phone,
            party_size, starts_at, ends_at, status, notes, created_at
     FROM table_reservations WHERE id = $1 AND hotel_id = $2`,
    [id, hotelId]
  );
  const existing = existingRows[0];
  if (!existing) throw new AppError(404, 'Table reservation not found');

  if (data.table_id) await ensureTableInOutlet({ query }, existing.outlet_id, data.table_id);

  const startsAt = data.starts_at ?? existing.starts_at;
  const endsAt = data.ends_at ?? existing.ends_at;
  if (new Date(endsAt) <= new Date(startsAt)) {
    throw new AppError(400, 'ends_at must be after starts_at');
  }

  let row;
  try {
    const { rows } = await query(
      `UPDATE table_reservations
       SET table_id = $3, party_size = $4, starts_at = $5::timestamptz,
           ends_at = $6::timestamptz, status = $7, notes = $8
       WHERE id = $1 AND hotel_id = $2
       RETURNING id, outlet_id, hotel_id, table_id, guest_id, contact_name, contact_phone,
                 party_size, starts_at, ends_at, status, notes, created_at`,
      [
        id,
        hotelId,
        data.table_id !== undefined ? data.table_id : existing.table_id,
        data.party_size ?? existing.party_size,
        startsAt,
        endsAt,
        data.status ?? existing.status,
        data.notes !== undefined ? data.notes : existing.notes,
      ]
    );
    row = rows[0];
  } catch (err) {
    if (err?.code === '23P01') {
      throw new AppError(409, 'Table is already reserved for the selected time slot');
    }
    throw err;
  }

  await writeAuditLog({
    actorId: actor.id,
    action: 'table_reservation.update',
    entity: 'table_reservation',
    entityId: id,
    hotelId,
    meta: { updatedFields: Object.keys(data) },
  });
  return row;
}

export async function deleteTableReservation(hotelId, id, actor) {
  const { rowCount } = await query(
    `UPDATE table_reservations SET status = 'cancelled' WHERE id = $1 AND hotel_id = $2`,
    [id, hotelId]
  );
  if (rowCount === 0) throw new AppError(404, 'Table reservation not found');
  await writeAuditLog({
    actorId: actor.id,
    action: 'table_reservation.cancel',
    entity: 'table_reservation',
    entityId: id,
    hotelId,
  });
}

export async function markTableReservationNoShows(graceMinutes = 30) {
  const { rowCount } = await query(
    `UPDATE table_reservations
     SET status = 'no_show'
     WHERE status = 'booked'
       AND starts_at < NOW() - make_interval(mins => $1)`,
    [graceMinutes]
  );
  return { marked_no_show: rowCount };
}

// ==================== BANQUET HALLS & EVENTS ====================

export async function listBanquetHalls(hotelId) {
  await ensureHotel({ query }, hotelId);
  const { rows } = await query(
    `SELECT id, hotel_id, name, capacity FROM banquet_halls WHERE hotel_id = $1 ORDER BY name ASC`,
    [hotelId]
  );
  return rows;
}

export async function createBanquetHall(hotelId, data, actor) {
  await ensureHotel({ query }, hotelId);
  let hall;
  try {
    const { rows } = await query(
      `INSERT INTO banquet_halls (hotel_id, name, capacity)
       VALUES ($1, $2, $3)
       RETURNING id, hotel_id, name, capacity`,
      [hotelId, data.name, data.capacity]
    );
    hall = rows[0];
  } catch (err) {
    mapUnique(err, 'Banquet hall name already exists for this hotel');
  }
  await writeAuditLog({
    actorId: actor.id,
    action: 'banquet_hall.create',
    entity: 'banquet_hall',
    entityId: hall.id,
    hotelId,
    meta: { name: hall.name, capacity: hall.capacity },
  });
  return hall;
}

export async function updateBanquetHall(hotelId, id, data, actor) {
  const { rows: existingRows } = await query(
    `SELECT id, hotel_id, name, capacity FROM banquet_halls WHERE id = $1 AND hotel_id = $2`,
    [id, hotelId]
  );
  const existing = existingRows[0];
  if (!existing) throw new AppError(404, 'Banquet hall not found');

  let hall;
  try {
    const { rows } = await query(
      `UPDATE banquet_halls SET name = $3, capacity = $4
       WHERE id = $1 AND hotel_id = $2
       RETURNING id, hotel_id, name, capacity`,
      [id, hotelId, data.name ?? existing.name, data.capacity ?? existing.capacity]
    );
    hall = rows[0];
  } catch (err) {
    mapUnique(err, 'Banquet hall name already exists for this hotel');
  }
  await writeAuditLog({
    actorId: actor.id,
    action: 'banquet_hall.update',
    entity: 'banquet_hall',
    entityId: id,
    hotelId,
    meta: { updatedFields: Object.keys(data) },
  });
  return hall;
}

export async function deleteBanquetHall(hotelId, id, actor) {
  const { rowCount: refs } = await query(
    `SELECT 1 FROM banquet_events WHERE hall_id = $1 AND hotel_id = $2 LIMIT 1`,
    [id, hotelId]
  );
  if (refs > 0) throw new AppError(409, 'Banquet hall has events and cannot be deleted');

  const { rowCount } = await query(
    `DELETE FROM banquet_halls WHERE id = $1 AND hotel_id = $2`,
    [id, hotelId]
  );
  if (rowCount === 0) throw new AppError(404, 'Banquet hall not found');
  await writeAuditLog({
    actorId: actor.id,
    action: 'banquet_hall.delete',
    entity: 'banquet_hall',
    entityId: id,
    hotelId,
  });
}

export async function listBanquetEvents(hotelId, { hallId, status } = {}) {
  await ensureHotel({ query }, hotelId);
  const conditions = ['hotel_id = $1'];
  const params = [hotelId];
  if (hallId) {
    params.push(hallId);
    conditions.push(`hall_id = $${params.length}`);
  }
  if (status) {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }
  const { rows } = await query(
    `SELECT id, hotel_id, hall_id, name, guest_id, company_id, starts_at, ends_at,
            expected_guests, status, menu_package, quoted_amount, deposit_amount, notes, created_at
     FROM banquet_events
     WHERE ${conditions.join(' AND ')}
     ORDER BY starts_at ASC`,
    params
  );
  return rows;
}

export async function createBanquetEvent(hotelId, data, actor) {
  await ensureHotel({ query }, hotelId);
  const { rows: hallRows } = await query(
    `SELECT id, capacity FROM banquet_halls WHERE id = $1 AND hotel_id = $2`,
    [data.hall_id, hotelId]
  );
  if (hallRows.length === 0) throw new AppError(400, 'Banquet hall does not belong to this hotel');

  let event;
  try {
    const { rows } = await query(
      `INSERT INTO banquet_events (
         hotel_id, hall_id, name, guest_id, company_id, starts_at, ends_at,
         expected_guests, status, menu_package, quoted_amount, deposit_amount, notes
       )
       VALUES ($1,$2,$3,$4,$5,$6::timestamptz,$7::timestamptz,$8,$9,$10::jsonb,$11,$12,$13)
       RETURNING id, hotel_id, hall_id, name, guest_id, company_id, starts_at, ends_at,
                 expected_guests, status, menu_package, quoted_amount, deposit_amount, notes, created_at`,
      [
        hotelId,
        data.hall_id,
        data.name,
        data.guest_id ?? null,
        data.company_id ?? null,
        data.starts_at,
        data.ends_at,
        data.expected_guests,
        data.status,
        data.menu_package ? JSON.stringify(data.menu_package) : null,
        round2(data.quoted_amount),
        round2(data.deposit_amount),
        data.notes ?? null,
      ]
    );
    event = rows[0];
  } catch (err) {
    if (err?.code === '23P01') {
      throw new AppError(409, 'Banquet hall is already booked for the selected time slot');
    }
    throw err;
  }

  await writeAuditLog({
    actorId: actor.id,
    action: 'banquet_event.create',
    entity: 'banquet_event',
    entityId: event.id,
    hotelId,
    meta: { hall_id: data.hall_id, name: data.name, status: data.status },
  });
  return event;
}

export async function updateBanquetEvent(hotelId, id, data, actor) {
  const { rows: existingRows } = await query(
    `SELECT id, hotel_id, hall_id, name, guest_id, company_id, starts_at, ends_at,
            expected_guests, status, menu_package, quoted_amount, deposit_amount, notes, created_at
     FROM banquet_events WHERE id = $1 AND hotel_id = $2`,
    [id, hotelId]
  );
  const existing = existingRows[0];
  if (!existing) throw new AppError(404, 'Banquet event not found');

  if (data.hall_id) {
    const { rowCount } = await query(
      `SELECT 1 FROM banquet_halls WHERE id = $1 AND hotel_id = $2`,
      [data.hall_id, hotelId]
    );
    if (rowCount === 0) throw new AppError(400, 'Banquet hall does not belong to this hotel');
  }

  const startsAt = data.starts_at ?? existing.starts_at;
  const endsAt = data.ends_at ?? existing.ends_at;
  if (new Date(endsAt) <= new Date(startsAt)) {
    throw new AppError(400, 'ends_at must be after starts_at');
  }

  let event;
  try {
    const { rows } = await query(
      `UPDATE banquet_events
       SET hall_id = $3, name = $4, starts_at = $5::timestamptz, ends_at = $6::timestamptz,
           expected_guests = $7, status = $8, menu_package = $9::jsonb,
           quoted_amount = $10, deposit_amount = $11, notes = $12
       WHERE id = $1 AND hotel_id = $2
       RETURNING id, hotel_id, hall_id, name, guest_id, company_id, starts_at, ends_at,
                 expected_guests, status, menu_package, quoted_amount, deposit_amount, notes, created_at`,
      [
        id,
        hotelId,
        data.hall_id ?? existing.hall_id,
        data.name ?? existing.name,
        startsAt,
        endsAt,
        data.expected_guests ?? existing.expected_guests,
        data.status ?? existing.status,
        data.menu_package !== undefined
          ? (data.menu_package ? JSON.stringify(data.menu_package) : null)
          : (existing.menu_package ? JSON.stringify(existing.menu_package) : null),
        data.quoted_amount !== undefined ? round2(data.quoted_amount) : existing.quoted_amount,
        data.deposit_amount !== undefined ? round2(data.deposit_amount) : existing.deposit_amount,
        data.notes !== undefined ? data.notes : existing.notes,
      ]
    );
    event = rows[0];
  } catch (err) {
    if (err?.code === '23P01') {
      throw new AppError(409, 'Banquet hall is already booked for the selected time slot');
    }
    throw err;
  }

  await writeAuditLog({
    actorId: actor.id,
    action: 'banquet_event.update',
    entity: 'banquet_event',
    entityId: id,
    hotelId,
    meta: { updatedFields: Object.keys(data) },
  });
  return event;
}

export async function deleteBanquetEvent(hotelId, id, actor) {
  const { rowCount } = await query(
    `UPDATE banquet_events SET status = 'cancelled' WHERE id = $1 AND hotel_id = $2`,
    [id, hotelId]
  );
  if (rowCount === 0) throw new AppError(404, 'Banquet event not found');
  await writeAuditLog({
    actorId: actor.id,
    action: 'banquet_event.cancel',
    entity: 'banquet_event',
    entityId: id,
    hotelId,
  });
}
