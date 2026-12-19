import { query, tx } from '../../database/db.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';
import { escapeLike } from '../../common/validation.js';
import { addDays, getHotelLocalDate, round2 } from '../../common/dates.js';
import { formatDocumentNumber, nextDocumentNumber } from '../../common/document-counters.js';
import { enqueueOutboxEvent } from '../../common/outbox.js';
import { getOrInitBusinessDate } from '../billing/billing.helpers.js';

function round3(n) {
  return Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
}
function round4(n) {
  return Math.round((Number(n) + Number.EPSILON) * 10000) / 10000;
}

function mapUnique(err, msg) {
  if (err?.code === '23505') throw new AppError(409, msg);
  throw err;
}

async function ensureHotel(executor, hotelId) {
  const { rows } = await executor.query(
    `SELECT h.id, h.currency_code, h.timezone, COALESCE(hs.settings, '{}'::jsonb) AS settings
     FROM hotels h
     LEFT JOIN hotel_settings hs ON hs.hotel_id = h.id
     WHERE h.id = $1 AND h.deleted_at IS NULL`,
    [hotelId]
  );
  if (rows.length === 0) throw new AppError(404, 'Hotel not found');
  return rows[0];
}

async function ensureStoreInHotel(executor, hotelId, storeId) {
  const { rows } = await executor.query(
    `SELECT id, hotel_id, name, store_type, is_active FROM stores WHERE id = $1 AND hotel_id = $2`,
    [storeId, hotelId]
  );
  if (rows.length === 0) throw new AppError(400, 'Store does not belong to this hotel');
  return rows[0];
}

async function resolveToBaseUnits(client, itemId, qty, uom) {
  const { rows: itemRows } = await client.query(
    `SELECT id, sku, name, base_uom, is_active FROM stock_items WHERE id = $1`,
    [itemId]
  );
  const item = itemRows[0];
  if (!item) throw new AppError(400, `Stock item ${itemId} not found`);

  const targetUom = (uom ?? item.base_uom).toLowerCase();
  if (targetUom === item.base_uom.toLowerCase()) {
    return { item, baseQty: round3(qty), factor: 1 };
  }

  const { rows: conv } = await client.query(
    `SELECT factor FROM item_uom_conversions WHERE item_id = $1 AND lower(uom) = lower($2)`,
    [itemId, targetUom]
  );
  if (conv.length === 0) {
    throw new AppError(400, `No UOM conversion from '${targetUom}' to '${item.base_uom}' for item ${item.sku}`);
  }
  const factor = Number(conv[0].factor);
  return { item, baseQty: round3(Number(qty) * factor), factor };
}

/**
 * Core append-only ledger helper. Must run inside caller's transaction.
 * Locks stock_levels row (caller should sort multi-line operations by item_id to avoid deadlocks).
 */
export async function applyStockMovementInTx(client, {
  hotelId,
  storeId,
  itemId,
  movementType,
  quantityDelta,
  unitCost = null,
  refType = null,
  refId = null,
  department = null,
  reason = null,
  businessDate,
  actorId = null,
}) {
  await client.query(
    `INSERT INTO stock_levels (store_id, item_id, quantity, avg_cost, reorder_level, par_level)
     VALUES ($1, $2, 0, 0, 0, 0)
     ON CONFLICT (store_id, item_id) DO NOTHING`,
    [storeId, itemId]
  );

  const { rows } = await client.query(
    `SELECT quantity, avg_cost, reorder_level, par_level
     FROM stock_levels
     WHERE store_id = $1 AND item_id = $2
     FOR UPDATE`,
    [storeId, itemId]
  );
  const level = rows[0];
  const oldQty = Number(level.quantity);
  const oldAvg = Number(level.avg_cost);
  const delta = round3(quantityDelta);
  const newQty = round3(oldQty + delta);

  if (newQty < 0) {
    throw new AppError(
      409,
      `Insufficient stock for item ${itemId} (available=${oldQty}, requested=${Math.abs(delta)})`
    );
  }

  let newAvg = oldAvg;
  let ledgerUnitCost = oldAvg;
  if (delta > 0 && (movementType === 'receipt' || movementType === 'transfer_in')) {
    const incomingCost = round4(unitCost ?? oldAvg);
    ledgerUnitCost = incomingCost;
    newAvg = newQty > 0
      ? round4(((oldQty * oldAvg) + (delta * incomingCost)) / newQty)
      : incomingCost;
  } else if (delta > 0 && unitCost !== null) {
    ledgerUnitCost = round4(unitCost);
  }

  const { rows: movRows } = await client.query(
    `INSERT INTO stock_movements (
       hotel_id, store_id, item_id, movement_type, quantity, unit_cost,
       ref_type, ref_id, department, reason, business_date, created_by
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::date,$12)
     ON CONFLICT (ref_type, ref_id, item_id, store_id) WHERE ref_type = 'pos_order_item' DO NOTHING
     RETURNING id, quantity, unit_cost`,
    [
      hotelId,
      storeId,
      itemId,
      movementType,
      delta,
      ledgerUnitCost,
      refType,
      refId,
      department,
      reason,
      businessDate,
      actorId,
    ]
  );

  // If deduped (e.g., redelivered POS event), do NOT update cached stock_levels!
  if (movRows.length === 0) {
    return { skipped: true, quantity: oldQty, avg_cost: oldAvg };
  }

  await client.query(
    `UPDATE stock_levels
     SET quantity = $3, avg_cost = $4
     WHERE store_id = $1 AND item_id = $2`,
    [storeId, itemId, newQty, newAvg]
  );

  const reorderLevel = Number(level.reorder_level);
  if (delta < 0 && reorderLevel > 0 && newQty <= reorderLevel) {
    const { rows: itemMeta } = await client.query(
      `SELECT name FROM stock_items WHERE id = $1`, [itemId]
    );
    const { rows: storeMeta } = await client.query(
      `SELECT name FROM stores WHERE id = $1`, [storeId]
    );
    await enqueueOutboxEvent(client, {
      hotelId,
      eventType: 'stock.low',
      payload: {
        store_id: storeId,
        store_name: storeMeta[0]?.name ?? '',
        item_id: itemId,
        item_name: itemMeta[0]?.name ?? '',
        quantity: newQty,
        reorder_level: reorderLevel,
      },
    });
  }

  return {
    skipped: false,
    movement_id: movRows[0].id,
    quantity: newQty,
    avg_cost: newAvg,
    unit_cost: ledgerUnitCost,
  };
}

// ==================== STOCK ITEMS & CONVERSIONS (group-wide) ====================

export async function listStockItems({ q, category, active_only } = {}) {
  const conditions = [];
  const params = [];
  if (q) {
    params.push(`%${escapeLike(q.toLowerCase())}%`);
    conditions.push(`(lower(name) LIKE $${params.length} OR lower(sku) LIKE $${params.length})`);
  }
  if (category) {
    params.push(category);
    conditions.push(`lower(category) = lower($${params.length})`);
  }
  if (active_only === 'true') conditions.push('is_active = TRUE');

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const { rows } = await query(
    `SELECT id, sku, name, category, base_uom, is_perishable, is_active, created_at
     FROM stock_items ${where}
     ORDER BY name ASC LIMIT 200`,
    params
  );
  return rows;
}

export async function getStockItemById(id) {
  const { rows } = await query(
    `SELECT id, sku, name, category, base_uom, is_perishable, is_active, created_at
     FROM stock_items WHERE id = $1`,
    [id]
  );
  if (rows.length === 0) throw new AppError(404, 'Stock item not found');
  const [{ rows: conversions }, { rows: suppliers }] = await Promise.all([
    query(`SELECT item_id, uom, factor FROM item_uom_conversions WHERE item_id = $1 ORDER BY uom`, [id]),
    query(
      `SELECT si.vendor_id, v.name AS vendor_name, si.vendor_sku, si.purchase_uom, si.last_price, si.lead_days
       FROM supplier_items si JOIN vendors v ON v.id = si.vendor_id
       WHERE si.item_id = $1 ORDER BY v.name`,
      [id]
    ),
  ]);
  return { ...rows[0], conversions, suppliers };
}

export async function createStockItem(data, actor) {
  let item;
  try {
    const { rows } = await query(
      `INSERT INTO stock_items (sku, name, category, base_uom, is_perishable, is_active)
       VALUES ($1,$2,$3,$4,$5,$6)
       RETURNING id, sku, name, category, base_uom, is_perishable, is_active, created_at`,
      [data.sku, data.name, data.category ?? null, data.base_uom, data.is_perishable, data.is_active]
    );
    item = rows[0];
  } catch (err) {
    mapUnique(err, 'Stock item SKU already exists');
  }
  await writeAuditLog({
    actorId: actor.id,
    action: 'stock_item.create',
    entity: 'stock_item',
    entityId: item.id,
    meta: { sku: item.sku, name: item.name },
  });
  return item;
}

export async function updateStockItem(id, data, actor) {
  const existing = await getStockItemById(id);
  let item;
  try {
    const { rows } = await query(
      `UPDATE stock_items
       SET sku = $2, name = $3, category = $4, base_uom = $5, is_perishable = $6, is_active = $7
       WHERE id = $1
       RETURNING id, sku, name, category, base_uom, is_perishable, is_active, created_at`,
      [
        id,
        data.sku ?? existing.sku,
        data.name ?? existing.name,
        data.category !== undefined ? data.category : existing.category,
        data.base_uom ?? existing.base_uom,
        data.is_perishable ?? existing.is_perishable,
        data.is_active ?? existing.is_active,
      ]
    );
    item = rows[0];
  } catch (err) {
    mapUnique(err, 'Stock item SKU already exists');
  }
  await writeAuditLog({
    actorId: actor.id,
    action: 'stock_item.update',
    entity: 'stock_item',
    entityId: id,
    meta: { updatedFields: Object.keys(data) },
  });
  return item;
}

export async function deleteStockItem(id, actor) {
  await getStockItemById(id);
  const { rows } = await query(
    `SELECT (
       (SELECT count(*)::int FROM stock_movements WHERE item_id = $1) +
       (SELECT count(*)::int FROM purchase_order_items WHERE item_id = $1) +
       (SELECT count(*)::int FROM recipe_items WHERE item_id = $1)
     ) AS cnt`,
    [id]
  );
  if (rows[0].cnt > 0) {
    throw new AppError(409, 'Stock item is used in movements, POs, or recipes; deactivate instead');
  }
  await query(`DELETE FROM stock_items WHERE id = $1`, [id]);
  await writeAuditLog({
    actorId: actor.id,
    action: 'stock_item.delete',
    entity: 'stock_item',
    entityId: id,
  });
}

export async function setItemConversions(id, conversions, actor) {
  await getStockItemById(id);
  await tx(async (client) => {
    await client.query(`DELETE FROM item_uom_conversions WHERE item_id = $1`, [id]);
    for (const c of conversions) {
      await client.query(
        `INSERT INTO item_uom_conversions (item_id, uom, factor)
         VALUES ($1, $2, $3)
         ON CONFLICT (item_id, uom) DO UPDATE SET factor = EXCLUDED.factor`,
        [id, c.uom, c.factor]
      );
    }
  });
  await writeAuditLog({
    actorId: actor.id,
    action: 'stock_item.conversions_set',
    entity: 'stock_item',
    entityId: id,
    meta: { count: conversions.length },
  });
  return { item_id: id, conversions };
}

export async function upsertSupplierItem(itemId, data, actor) {
  await getStockItemById(itemId);
  const { rowCount } = await query(`SELECT 1 FROM vendors WHERE id = $1`, [data.vendor_id]);
  if (rowCount === 0) throw new AppError(400, 'Vendor not found');

  const { rows } = await query(
    `INSERT INTO supplier_items (vendor_id, item_id, vendor_sku, purchase_uom, last_price, lead_days)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (vendor_id, item_id) DO UPDATE SET
       vendor_sku = EXCLUDED.vendor_sku,
       purchase_uom = EXCLUDED.purchase_uom,
       last_price = EXCLUDED.last_price,
       lead_days = EXCLUDED.lead_days
     RETURNING vendor_id, item_id, vendor_sku, purchase_uom, last_price, lead_days`,
    [data.vendor_id, itemId, data.vendor_sku ?? null, data.purchase_uom ?? null, data.last_price ?? null, data.lead_days ?? null]
  );
  await writeAuditLog({
    actorId: actor.id,
    action: 'supplier_item.upsert',
    entity: 'stock_item',
    entityId: itemId,
    meta: { vendor_id: data.vendor_id },
  });
  return rows[0];
}

// ==================== STORES ====================

export async function listStores(hotelId) {
  await ensureHotel({ query }, hotelId);
  const { rows } = await query(
    `SELECT id, hotel_id, name, store_type, is_active FROM stores WHERE hotel_id = $1 ORDER BY name`,
    [hotelId]
  );
  return rows;
}

export async function createStore(hotelId, data, actor) {
  await ensureHotel({ query }, hotelId);
  let store;
  try {
    const { rows } = await query(
      `INSERT INTO stores (hotel_id, name, store_type, is_active)
       VALUES ($1,$2,$3,$4)
       RETURNING id, hotel_id, name, store_type, is_active`,
      [hotelId, data.name, data.store_type, data.is_active]
    );
    store = rows[0];
  } catch (err) {
    mapUnique(err, 'Store name already exists for this hotel');
  }
  await writeAuditLog({
    actorId: actor.id,
    action: 'store.create',
    entity: 'store',
    entityId: store.id,
    hotelId,
    meta: { name: store.name, store_type: store.store_type },
  });
  return store;
}

export async function updateStore(hotelId, id, data, actor) {
  const existing = await ensureStoreInHotel({ query }, hotelId, id);
  let store;
  try {
    const { rows } = await query(
      `UPDATE stores SET name = $3, store_type = $4, is_active = $5
       WHERE id = $1 AND hotel_id = $2
       RETURNING id, hotel_id, name, store_type, is_active`,
      [id, hotelId, data.name ?? existing.name, data.store_type ?? existing.store_type, data.is_active ?? existing.is_active]
    );
    store = rows[0];
  } catch (err) {
    mapUnique(err, 'Store name already exists for this hotel');
  }
  await writeAuditLog({
    actorId: actor.id,
    action: 'store.update',
    entity: 'store',
    entityId: id,
    hotelId,
    meta: { updatedFields: Object.keys(data) },
  });
  return store;
}

export async function setStoreReorderLevels(hotelId, storeId, data, actor) {
  await ensureStoreInHotel({ query }, hotelId, storeId);
  const { rows } = await query(
    `INSERT INTO stock_levels (store_id, item_id, quantity, avg_cost, reorder_level, par_level)
     VALUES ($1, $2, 0, 0, $3, $4)
     ON CONFLICT (store_id, item_id) DO UPDATE SET
       reorder_level = EXCLUDED.reorder_level,
       par_level = EXCLUDED.par_level
     RETURNING store_id, item_id, quantity, avg_cost, reorder_level, par_level`,
    [storeId, data.item_id, round3(data.reorder_level), round3(data.par_level)]
  );
  await writeAuditLog({
    actorId: actor.id,
    action: 'stock_level.reorder_set',
    entity: 'store',
    entityId: storeId,
    hotelId,
    meta: { item_id: data.item_id, reorder_level: data.reorder_level, par_level: data.par_level },
  });
  return rows[0];
}

// ==================== STOCK LEVELS, MOVEMENTS, ISSUE, ADJUST, TRANSFER ====================

export async function listStockLevels(hotelId, { storeId, low } = {}) {
  await ensureHotel({ query }, hotelId);
  const conditions = ['s.hotel_id = $1'];
  const params = [hotelId];
  if (storeId) {
    params.push(storeId);
    conditions.push(`sl.store_id = $${params.length}`);
  }
  if (low === 'true') {
    conditions.push('sl.reorder_level > 0 AND sl.quantity <= sl.reorder_level');
  }
  const { rows } = await query(
    `SELECT sl.store_id, s.name AS store_name, sl.item_id, si.sku, si.name AS item_name,
            si.base_uom, sl.quantity, sl.avg_cost, sl.reorder_level, sl.par_level,
            (sl.quantity * sl.avg_cost)::numeric(14,2) AS stock_value
     FROM stock_levels sl
     JOIN stores s ON s.id = sl.store_id
     JOIN stock_items si ON si.id = sl.item_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY s.name, si.name`,
    params
  );
  return rows;
}

export async function listStockMovements(hotelId, { storeId, itemId, from, to } = {}) {
  await ensureHotel({ query }, hotelId);
  const conditions = ['hotel_id = $1'];
  const params = [hotelId];
  if (storeId) {
    params.push(storeId);
    conditions.push(`store_id = $${params.length}`);
  }
  if (itemId) {
    params.push(itemId);
    conditions.push(`item_id = $${params.length}`);
  }
  if (from) {
    params.push(from);
    conditions.push(`business_date >= $${params.length}::date`);
  }
  if (to) {
    params.push(to);
    conditions.push(`business_date <= $${params.length}::date`);
  }
  const { rows } = await query(
    `SELECT id, hotel_id, store_id, item_id, movement_type, quantity, unit_cost,
            ref_type, ref_id, department, reason, business_date::text AS business_date,
            created_by, created_at
     FROM stock_movements
     WHERE ${conditions.join(' AND ')}
     ORDER BY id DESC LIMIT 200`,
    params
  );
  return rows;
}

export async function issueStock(hotelId, data, actor) {
  const results = await tx(async (client) => {
    await ensureStoreInHotel(client, hotelId, data.store_id);
    const businessDate = await getOrInitBusinessDate(client, hotelId);

    // Sort by item_id to avoid deadlocks on concurrent multi-line issues.
    const sorted = [...data.items].sort((a, b) => a.item_id.localeCompare(b.item_id));
    const out = [];
    for (const line of sorted) {
      const { baseQty } = await resolveToBaseUnits(client, line.item_id, line.quantity, line.uom);
      const res = await applyStockMovementInTx(client, {
        hotelId,
        storeId: data.store_id,
        itemId: line.item_id,
        movementType: 'issue',
        quantityDelta: -baseQty,
        department: data.department ?? null,
        reason: data.reason ?? null,
        businessDate,
        actorId: actor.id,
      });
      out.push({ item_id: line.item_id, issued: baseQty, ...res });
    }
    return out;
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'stock.issue',
    entity: 'store',
    entityId: data.store_id,
    hotelId,
    meta: { department: data.department ?? null, lines: results.length },
  });
  return results;
}

export async function adjustStock(hotelId, data, actor) {
  const result = await tx(async (client) => {
    await ensureStoreInHotel(client, hotelId, data.store_id);
    const businessDate = await getOrInitBusinessDate(client, hotelId);
    const sign = data.quantity < 0 ? -1 : 1;
    const { baseQty } = await resolveToBaseUnits(client, data.item_id, Math.abs(data.quantity), data.uom);
    return applyStockMovementInTx(client, {
      hotelId,
      storeId: data.store_id,
      itemId: data.item_id,
      movementType: data.movement_type,
      quantityDelta: sign * baseQty,
      unitCost: data.unit_cost ?? null,
      reason: data.reason,
      businessDate,
      actorId: actor.id,
    });
  });

  await writeAuditLog({
    actorId: actor.id,
    action: `stock.${data.movement_type}`,
    entity: 'store',
    entityId: data.store_id,
    hotelId,
    meta: { item_id: data.item_id, quantity: data.quantity, reason: data.reason },
  });
  return result;
}

export async function createTransfer(hotelId, data, actor) {
  const hotel = await ensureHotel({ query }, hotelId);
  const period = getHotelLocalDate(hotel.timezone).slice(0, 4);

  const transfer = await tx(async (client) => {
    await ensureStoreInHotel(client, hotelId, data.from_store_id);
    const { rows: toRows } = await client.query(
      `SELECT id, hotel_id FROM stores WHERE id = $1`, [data.to_store_id]
    );
    if (toRows.length === 0) throw new AppError(400, 'Destination store not found');

    const businessDate = await getOrInitBusinessDate(client, hotelId);
    const seq = await nextDocumentNumber(client, hotelId, 'TRF', period);
    const transferNo = formatDocumentNumber('TRF', period, seq);

    const { rows: trfRows } = await client.query(
      `INSERT INTO stock_transfers (transfer_no, from_store_id, to_store_id, status, created_by)
       VALUES ($1,$2,$3,'in_transit',$4)
       RETURNING id, transfer_no, from_store_id, to_store_id, status, created_by, received_by, created_at, received_at`,
      [transferNo, data.from_store_id, data.to_store_id, actor.id]
    );
    const trf = trfRows[0];

    const sorted = [...data.items].sort((a, b) => a.item_id.localeCompare(b.item_id));
    const lines = [];
    for (const line of sorted) {
      const { baseQty } = await resolveToBaseUnits(client, line.item_id, line.quantity, line.uom);
      const mov = await applyStockMovementInTx(client, {
        hotelId,
        storeId: data.from_store_id,
        itemId: line.item_id,
        movementType: 'transfer_out',
        quantityDelta: -baseQty,
        refType: 'stock_transfer',
        refId: trf.id,
        businessDate,
        actorId: actor.id,
      });
      await client.query(
        `INSERT INTO stock_transfer_items (transfer_id, item_id, quantity, unit_cost)
         VALUES ($1,$2,$3,$4)`,
        [trf.id, line.item_id, baseQty, mov.unit_cost]
      );
      lines.push({ item_id: line.item_id, quantity: baseQty, unit_cost: mov.unit_cost });
    }
    return { ...trf, items: lines };
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'stock_transfer.create',
    entity: 'stock_transfer',
    entityId: transfer.id,
    hotelId,
    meta: { transfer_no: transfer.transfer_no, to_store_id: data.to_store_id },
  });
  return transfer;
}

export async function receiveTransfer(hotelId, transferId, actor) {
  const result = await tx(async (client) => {
    const { rows } = await client.query(
      `SELECT st.id, st.transfer_no, st.from_store_id, st.to_store_id, st.status, ts.hotel_id AS to_hotel_id
       FROM stock_transfers st
       JOIN stores ts ON ts.id = st.to_store_id
       WHERE st.id = $1
       FOR UPDATE OF st`,
      [transferId]
    );
    const trf = rows[0];
    if (!trf || trf.to_hotel_id !== hotelId) {
      throw new AppError(404, 'Stock transfer not found for this receiving hotel');
    }
    if (trf.status !== 'in_transit') {
      throw new AppError(409, `Transfer is already ${trf.status}`);
    }

    const { rows: lines } = await client.query(
      `SELECT item_id, quantity, unit_cost
       FROM stock_transfer_items WHERE transfer_id = $1 ORDER BY item_id ASC`,
      [transferId]
    );
    const businessDate = await getOrInitBusinessDate(client, hotelId);
    for (const line of lines) {
      await applyStockMovementInTx(client, {
        hotelId,
        storeId: trf.to_store_id,
        itemId: line.item_id,
        movementType: 'transfer_in',
        quantityDelta: Number(line.quantity),
        unitCost: Number(line.unit_cost),
        refType: 'stock_transfer',
        refId: trf.id,
        businessDate,
        actorId: actor.id,
      });
    }

    const { rows: updated } = await client.query(
      `UPDATE stock_transfers
       SET status = 'received', received_by = $2, received_at = NOW()
       WHERE id = $1
       RETURNING id, transfer_no, from_store_id, to_store_id, status, received_by, received_at`,
      [transferId, actor.id]
    );
    return { ...updated[0], items: lines };
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'stock_transfer.receive',
    entity: 'stock_transfer',
    entityId: transferId,
    hotelId,
  });
  return result;
}

// ==================== STOCK COUNTS ====================

export async function listStockCounts(hotelId) {
  await ensureHotel({ query }, hotelId);
  const { rows } = await query(
    `SELECT id, hotel_id, store_id, count_no, status, counted_by, posted_by, created_at
     FROM stock_counts WHERE hotel_id = $1 ORDER BY created_at DESC LIMIT 100`,
    [hotelId]
  );
  return rows;
}

export async function createStockCount(hotelId, { store_id }, actor) {
  const hotel = await ensureHotel({ query }, hotelId);
  const period = getHotelLocalDate(hotel.timezone).slice(0, 4);

  const count = await tx(async (client) => {
    await ensureStoreInHotel(client, hotelId, store_id);
    const seq = await nextDocumentNumber(client, hotelId, 'CNT', period);
    const countNo = formatDocumentNumber('CNT', period, seq);
    const { rows } = await client.query(
      `INSERT INTO stock_counts (hotel_id, store_id, count_no, status, counted_by)
       VALUES ($1,$2,$3,'open',$4)
       RETURNING id, hotel_id, store_id, count_no, status, counted_by, posted_by, created_at`,
      [hotelId, store_id, countNo, actor.id]
    );
    const sc = rows[0];
    await client.query(
      `INSERT INTO stock_count_lines (count_id, item_id, system_quantity)
       SELECT $1, item_id, quantity FROM stock_levels WHERE store_id = $2`,
      [sc.id, store_id]
    );
    const { rows: lines } = await client.query(
      `SELECT count_id, item_id, system_quantity, counted_quantity FROM stock_count_lines WHERE count_id = $1`,
      [sc.id]
    );
    return { ...sc, lines };
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'stock_count.create',
    entity: 'stock_count',
    entityId: count.id,
    hotelId,
    meta: { count_no: count.count_no, store_id },
  });
  return count;
}

export async function enterStockCountLines(hotelId, countId, { lines, submit }, actor) {
  const result = await tx(async (client) => {
    const { rows } = await client.query(
      `SELECT id, store_id, status FROM stock_counts WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [countId, hotelId]
    );
    const sc = rows[0];
    if (!sc) throw new AppError(404, 'Stock count not found');
    if (sc.status === 'posted') throw new AppError(409, 'Posted stock count cannot be modified');

    for (const line of lines) {
      const { rows: sysRows } = await client.query(
        `SELECT COALESCE(quantity, 0) AS qty FROM stock_levels WHERE store_id = $1 AND item_id = $2`,
        [sc.store_id, line.item_id]
      );
      const sysQty = Number(sysRows[0]?.qty ?? 0);
      await client.query(
        `INSERT INTO stock_count_lines (count_id, item_id, system_quantity, counted_quantity)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (count_id, item_id) DO UPDATE SET counted_quantity = EXCLUDED.counted_quantity`,
        [countId, line.item_id, sysQty, round3(line.counted_quantity)]
      );
    }

    if (submit) {
      await client.query(
        `UPDATE stock_counts SET status = 'submitted', counted_by = $2 WHERE id = $1`,
        [countId, actor.id]
      );
    }
    const { rows: allLines } = await client.query(
      `SELECT count_id, item_id, system_quantity, counted_quantity
       FROM stock_count_lines WHERE count_id = $1 ORDER BY item_id`,
      [countId]
    );
    return { id: countId, status: submit ? 'submitted' : sc.status, lines: allLines };
  });
  return result;
}

export async function postStockCount(hotelId, countId, { reason }, actor) {
  const result = await tx(async (client) => {
    const { rows } = await client.query(
      `SELECT id, store_id, count_no, status FROM stock_counts WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [countId, hotelId]
    );
    const sc = rows[0];
    if (!sc) throw new AppError(404, 'Stock count not found');
    if (sc.status === 'posted') throw new AppError(409, 'Stock count has already been posted');

    const { rows: lines } = await client.query(
      `SELECT item_id, system_quantity, counted_quantity
       FROM stock_count_lines
       WHERE count_id = $1 AND counted_quantity IS NOT NULL
       ORDER BY item_id ASC`,
      [countId]
    );
    const businessDate = await getOrInitBusinessDate(client, hotelId);
    const variances = [];
    for (const line of lines) {
      const diff = round3(Number(line.counted_quantity) - Number(line.system_quantity));
      if (diff === 0) continue;
      await applyStockMovementInTx(client, {
        hotelId,
        storeId: sc.store_id,
        itemId: line.item_id,
        movementType: 'count_adjust',
        quantityDelta: diff,
        refType: 'stock_count',
        refId: countId,
        reason,
        businessDate,
        actorId: actor.id,
      });
      variances.push({ item_id: line.item_id, variance: diff });
    }

    await client.query(
      `UPDATE stock_counts SET status = 'posted', posted_by = $2 WHERE id = $1`,
      [countId, actor.id]
    );
    return { id: countId, count_no: sc.count_no, status: 'posted', variances };
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'stock_count.post',
    entity: 'stock_count',
    entityId: countId,
    hotelId,
    meta: { variances: result.variances.length },
  });
  return result;
}

// ==================== REQUISITIONS ====================

export async function listRequisitions(hotelId) {
  await ensureHotel({ query }, hotelId);
  const { rows } = await query(
    `SELECT id, hotel_id, pr_no, store_id, department, status, requested_by, approved_by,
            needed_by::text AS needed_by, notes, created_at
     FROM purchase_requisitions WHERE hotel_id = $1 ORDER BY created_at DESC LIMIT 100`,
    [hotelId]
  );
  return rows;
}

export async function createRequisition(hotelId, data, actor) {
  const hotel = await ensureHotel({ query }, hotelId);
  const period = getHotelLocalDate(hotel.timezone).slice(0, 4);

  const pr = await tx(async (client) => {
    await ensureStoreInHotel(client, hotelId, data.store_id);
    const seq = await nextDocumentNumber(client, hotelId, 'PR', period);
    const prNo = formatDocumentNumber('PR', period, seq);
    const { rows } = await client.query(
      `INSERT INTO purchase_requisitions (
         hotel_id, pr_no, store_id, department, status, requested_by, needed_by, notes
       )
       VALUES ($1,$2,$3,$4,'submitted',$5,$6::date,$7)
       RETURNING id, hotel_id, pr_no, store_id, department, status, requested_by, approved_by,
                 needed_by::text AS needed_by, notes, created_at`,
      [hotelId, prNo, data.store_id, data.department ?? null, actor.id, data.needed_by ?? null, data.notes ?? null]
    );
    const created = rows[0];
    const items = [];
    for (const item of data.items) {
      const { rows: itRows } = await client.query(
        `INSERT INTO purchase_requisition_items (requisition_id, item_id, quantity, uom)
         VALUES ($1,$2,$3,$4)
         RETURNING id, requisition_id, item_id, quantity, uom`,
        [created.id, item.item_id, round3(item.quantity), item.uom.toLowerCase()]
      );
      items.push(itRows[0]);
    }
    return { ...created, items };
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'purchase_requisition.create',
    entity: 'purchase_requisition',
    entityId: pr.id,
    hotelId,
    meta: { pr_no: pr.pr_no },
  });
  return pr;
}

export async function updateRequisition(hotelId, id, data, actor) {
  const { rows: existingRows } = await query(
    `SELECT id, status, needed_by::text AS needed_by, notes FROM purchase_requisitions WHERE id = $1 AND hotel_id = $2`,
    [id, hotelId]
  );
  const existing = existingRows[0];
  if (!existing) throw new AppError(404, 'Requisition not found');
  if (existing.status === 'approved' || existing.status === 'converted') {
    throw new AppError(409, `Requisition is ${existing.status} and cannot be edited`);
  }
  const { rows } = await query(
    `UPDATE purchase_requisitions
     SET status = $3, needed_by = $4::date, notes = $5
     WHERE id = $1 AND hotel_id = $2
     RETURNING id, hotel_id, pr_no, store_id, department, status, requested_by, approved_by,
               needed_by::text AS needed_by, notes, created_at`,
    [id, hotelId, data.status ?? existing.status, data.needed_by !== undefined ? data.needed_by : existing.needed_by, data.notes !== undefined ? data.notes : existing.notes]
  );
  await writeAuditLog({
    actorId: actor.id,
    action: 'purchase_requisition.update',
    entity: 'purchase_requisition',
    entityId: id,
    hotelId,
    meta: { updatedFields: Object.keys(data) },
  });
  return rows[0];
}

export async function approveRequisition(hotelId, id, actor) {
  const { rows } = await query(
    `UPDATE purchase_requisitions
     SET status = 'approved', approved_by = $3
     WHERE id = $1 AND hotel_id = $2 AND status IN ('draft','submitted')
     RETURNING id, hotel_id, pr_no, store_id, department, status, requested_by, approved_by,
               needed_by::text AS needed_by, notes, created_at`,
    [id, hotelId, actor.id]
  );
  if (rows.length === 0) {
    throw new AppError(409, 'Requisition not found or not in draft/submitted status');
  }
  await writeAuditLog({
    actorId: actor.id,
    action: 'purchase_requisition.approve',
    entity: 'purchase_requisition',
    entityId: id,
    hotelId,
  });
  return rows[0];
}

// ==================== PURCHASE ORDERS ====================

export async function listPurchaseOrders(hotelId, { status, vendorId } = {}) {
  await ensureHotel({ query }, hotelId);
  const conditions = ['hotel_id = $1'];
  const params = [hotelId];
  if (status) {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }
  if (vendorId) {
    params.push(vendorId);
    conditions.push(`vendor_id = $${params.length}`);
  }
  const { rows } = await query(
    `SELECT id, hotel_id, po_no, vendor_id, store_id, requisition_id, status, currency_code,
            subtotal, tax_total, total, expected_date::text AS expected_date,
            created_by, approved_by, approved_at, sent_at, notes, created_at
     FROM purchase_orders WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC LIMIT 100`,
    [hotelId, ...params.slice(1)]
  );
  return rows;
}

export async function getPurchaseOrderById(hotelId, id) {
  const { rows } = await query(
    `SELECT id, hotel_id, po_no, vendor_id, store_id, requisition_id, status, currency_code,
            subtotal, tax_total, total, expected_date::text AS expected_date,
            created_by, approved_by, approved_at, sent_at, notes, created_at
     FROM purchase_orders WHERE id = $1 AND hotel_id = $2`,
    [id, hotelId]
  );
  if (rows.length === 0) throw new AppError(404, 'Purchase order not found');
  const { rows: items } = await query(
    `SELECT id, po_id, item_id, quantity, received_quantity, uom, unit_price, tax_percent
     FROM purchase_order_items WHERE po_id = $1 ORDER BY id`,
    [id]
  );
  return { ...rows[0], items };
}

export async function createPurchaseOrder(hotelId, data, actor) {
  const hotel = await ensureHotel({ query }, hotelId);
  const period = getHotelLocalDate(hotel.timezone).slice(0, 4);
  const threshold = Number(hotel.settings?.po_approval_threshold ?? 0);

  const po = await tx(async (client) => {
    await ensureStoreInHotel(client, hotelId, data.store_id);
    const { rowCount: vOk } = await client.query(`SELECT 1 FROM vendors WHERE id = $1`, [data.vendor_id]);
    if (vOk === 0) throw new AppError(400, 'Vendor not found');

    let subtotal = 0;
    let taxTotal = 0;
    for (const line of data.items) {
      const lineSub = round2(Number(line.quantity) * Number(line.unit_price));
      const lineTax = round2(lineSub * (Number(line.tax_percent) / 100));
      subtotal = round2(subtotal + lineSub);
      taxTotal = round2(taxTotal + lineTax);
    }
    const total = round2(subtotal + taxTotal);
    const initialStatus = total > threshold ? 'pending_approval' : 'approved';

    const seq = await nextDocumentNumber(client, hotelId, 'PO', period);
    const poNo = formatDocumentNumber('PO', period, seq);
    const { rows } = await client.query(
      `INSERT INTO purchase_orders (
         hotel_id, po_no, vendor_id, store_id, requisition_id, status, currency_code,
         subtotal, tax_total, total, expected_date, created_by, notes
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::date,$12,$13)
       RETURNING id, hotel_id, po_no, vendor_id, store_id, requisition_id, status, currency_code,
                 subtotal, tax_total, total, expected_date::text AS expected_date,
                 created_by, approved_by, approved_at, sent_at, notes, created_at`,
      [
        hotelId,
        poNo,
        data.vendor_id,
        data.store_id,
        data.requisition_id ?? null,
        initialStatus,
        hotel.currency_code,
        subtotal,
        taxTotal,
        total,
        data.expected_date ?? null,
        actor.id,
        data.notes ?? null,
      ]
    );
    const created = rows[0];
    const items = [];
    for (const line of data.items) {
      const { rows: itRows } = await client.query(
        `INSERT INTO purchase_order_items (po_id, item_id, quantity, uom, unit_price, tax_percent)
         VALUES ($1,$2,$3,$4,$5,$6)
         RETURNING id, po_id, item_id, quantity, received_quantity, uom, unit_price, tax_percent`,
        [created.id, line.item_id, round3(line.quantity), line.uom.toLowerCase(), round4(line.unit_price), line.tax_percent]
      );
      items.push(itRows[0]);
    }
    if (data.requisition_id) {
      await client.query(
        `UPDATE purchase_requisitions SET status = 'converted' WHERE id = $1 AND hotel_id = $2`,
        [data.requisition_id, hotelId]
      );
    }
    return { ...created, items };
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'purchase_order.create',
    entity: 'purchase_order',
    entityId: po.id,
    hotelId,
    meta: { po_no: po.po_no, total: po.total, status: po.status },
  });
  return po;
}

export async function updatePurchaseOrder(hotelId, id, data, actor) {
  const existing = await getPurchaseOrderById(hotelId, id);
  if (existing.status === 'received' || existing.status === 'cancelled' || existing.status === 'closed') {
    throw new AppError(409, `Purchase order is ${existing.status} and cannot be edited`);
  }
  const { rows } = await query(
    `UPDATE purchase_orders
     SET expected_date = $3::date, notes = $4, status = $5
     WHERE id = $1 AND hotel_id = $2
     RETURNING id, hotel_id, po_no, vendor_id, store_id, requisition_id, status, currency_code,
               subtotal, tax_total, total, expected_date::text AS expected_date,
               created_by, approved_by, approved_at, sent_at, notes, created_at`,
    [
      id,
      hotelId,
      data.expected_date !== undefined ? data.expected_date : existing.expected_date,
      data.notes !== undefined ? data.notes : existing.notes,
      data.status ?? existing.status,
    ]
  );
  await writeAuditLog({
    actorId: actor.id,
    action: 'purchase_order.update',
    entity: 'purchase_order',
    entityId: id,
    hotelId,
    meta: { updatedFields: Object.keys(data) },
  });
  return rows[0];
}

export async function approvePurchaseOrder(hotelId, id, actor) {
  const { rows } = await query(
    `SELECT id, po_no, status, created_by FROM purchase_orders WHERE id = $1 AND hotel_id = $2`,
    [id, hotelId]
  );
  const po = rows[0];
  if (!po) throw new AppError(404, 'Purchase order not found');
  if (po.status !== 'draft' && po.status !== 'pending_approval') {
    throw new AppError(409, `Cannot approve PO in status '${po.status}'`);
  }
  if (po.created_by === actor.id) {
    throw new AppError(403, 'Purchase order approver must be different from creator');
  }

  const { rows: updated } = await query(
    `UPDATE purchase_orders
     SET status = 'approved', approved_by = $3, approved_at = NOW()
     WHERE id = $1 AND hotel_id = $2
     RETURNING id, hotel_id, po_no, status, total, approved_by, approved_at`,
    [id, hotelId, actor.id]
  );
  await writeAuditLog({
    actorId: actor.id,
    action: 'purchase_order.approve',
    entity: 'purchase_order',
    entityId: id,
    hotelId,
    meta: { po_no: po.po_no },
  });
  return updated[0];
}

export async function sendPurchaseOrder(hotelId, id, actor) {
  const po = await tx(async (client) => {
    const { rows } = await client.query(
      `SELECT id, po_no, vendor_id, total, status FROM purchase_orders
       WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [id, hotelId]
    );
    const cur = rows[0];
    if (!cur) throw new AppError(404, 'Purchase order not found');
    if (cur.status !== 'approved') {
      throw new AppError(409, `Only approved purchase orders can be sent (current: ${cur.status})`);
    }
    const { rows: updated } = await client.query(
      `UPDATE purchase_orders SET status = 'sent', sent_at = NOW()
       WHERE id = $1
       RETURNING id, hotel_id, po_no, vendor_id, total, status, sent_at`,
      [id]
    );
    await enqueueOutboxEvent(client, {
      hotelId,
      eventType: 'purchase_order.sent',
      payload: { po_id: id, po_no: cur.po_no, vendor_id: cur.vendor_id, total: Number(cur.total) },
    });
    return updated[0];
  });
  await writeAuditLog({
    actorId: actor.id,
    action: 'purchase_order.send',
    entity: 'purchase_order',
    entityId: id,
    hotelId,
  });
  return po;
}

export async function cancelPurchaseOrder(hotelId, id, actor) {
  const po = await tx(async (client) => {
    const { rows } = await client.query(
      `SELECT id, po_no, status FROM purchase_orders WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [id, hotelId]
    );
    const cur = rows[0];
    if (!cur) throw new AppError(404, 'Purchase order not found');
    if (cur.status === 'cancelled' || cur.status === 'received' || cur.status === 'closed') {
      throw new AppError(409, `Cannot cancel PO in status '${cur.status}'`);
    }
    const { rowCount: received } = await client.query(
      `SELECT 1 FROM purchase_order_items WHERE po_id = $1 AND received_quantity > 0 LIMIT 1`,
      [id]
    );
    if (received > 0) {
      throw new AppError(409, 'Cannot cancel a purchase order that has already received goods');
    }
    const { rows: updated } = await client.query(
      `UPDATE purchase_orders SET status = 'cancelled'
       WHERE id = $1
       RETURNING id, hotel_id, po_no, status`,
      [id]
    );
    return updated[0];
  });
  await writeAuditLog({
    actorId: actor.id,
    action: 'purchase_order.cancel',
    entity: 'purchase_order',
    entityId: id,
    hotelId,
  });
  return po;
}

// ==================== GOODS RECEIPTS ====================

export async function createGoodsReceipt(hotelId, data, actor) {
  const hotel = await ensureHotel({ query }, hotelId);
  const period = getHotelLocalDate(hotel.timezone).slice(0, 4);
  const tolerancePct = Number(hotel.settings?.po_receive_tolerance_pct ?? 0);

  const grn = await tx(async (client) => {
    await ensureStoreInHotel(client, hotelId, data.store_id);
    const businessDate = await getOrInitBusinessDate(client, hotelId);

    let po = null;
    if (data.po_id) {
      const { rows: poRows } = await client.query(
        `SELECT id, status FROM purchase_orders WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
        [data.po_id, hotelId]
      );
      po = poRows[0];
      if (!po) throw new AppError(404, 'Purchase order not found in this hotel');
      if (!['approved', 'sent', 'partially_received'].includes(po.status)) {
        throw new AppError(409, `Cannot receive goods against PO in status '${po.status}'`);
      }
    }

    const seq = await nextDocumentNumber(client, hotelId, 'GRN', period);
    const grnNo = formatDocumentNumber('GRN', period, seq);
    const { rows: grnRows } = await client.query(
      `INSERT INTO goods_receipts (hotel_id, grn_no, po_id, vendor_id, store_id, supplier_invoice_no, received_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       RETURNING id, hotel_id, grn_no, po_id, vendor_id, store_id, supplier_invoice_no, received_by, received_at`,
      [hotelId, grnNo, data.po_id ?? null, data.vendor_id, data.store_id, data.supplier_invoice_no ?? null, actor.id]
    );
    const createdGrn = grnRows[0];

    const sorted = [...data.items].sort((a, b) => a.item_id.localeCompare(b.item_id));
    const lines = [];
    for (const line of sorted) {
      const { baseQty, factor } = await resolveToBaseUnits(client, line.item_id, line.quantity, line.uom);
      const baseUnitCost = round4(Number(line.unit_cost) / factor);

      if (line.po_item_id) {
        const { rows: poiRows } = await client.query(
          `SELECT id, quantity, received_quantity FROM purchase_order_items
           WHERE id = $1 AND po_id = $2 FOR UPDATE`,
          [line.po_item_id, data.po_id]
        );
        const poi = poiRows[0];
        if (!poi) throw new AppError(400, 'PO line item does not belong to the specified PO');
        const maxAllowed = round3(Number(poi.quantity) * (1 + tolerancePct / 100));
        const nextReceived = round3(Number(poi.received_quantity) + Number(line.quantity));
        if (nextReceived > maxAllowed) {
          throw new AppError(409, `Received quantity exceeds PO limit (max=${maxAllowed}, attempted=${nextReceived})`);
        }
        await client.query(
          `UPDATE purchase_order_items SET received_quantity = $2 WHERE id = $1`,
          [poi.id, nextReceived]
        );
      }

      const mov = await applyStockMovementInTx(client, {
        hotelId,
        storeId: data.store_id,
        itemId: line.item_id,
        movementType: 'receipt',
        quantityDelta: baseQty,
        unitCost: baseUnitCost,
        refType: 'goods_receipt',
        refId: createdGrn.id,
        businessDate,
        actorId: actor.id,
      });

      const { rows: griRows } = await client.query(
        `INSERT INTO goods_receipt_items (grn_id, po_item_id, item_id, quantity, unit_cost, batch_no, expiry_date)
         VALUES ($1,$2,$3,$4,$5,$6,$7::date)
         RETURNING id, grn_id, po_item_id, item_id, quantity, unit_cost, batch_no, expiry_date::text AS expiry_date`,
        [createdGrn.id, line.po_item_id ?? null, line.item_id, baseQty, baseUnitCost, line.batch_no ?? null, line.expiry_date ?? null]
      );
      lines.push({ ...griRows[0], new_avg_cost: mov.avg_cost, new_quantity: mov.quantity });
    }

    let poStatus = null;
    if (po) {
      const { rows: check } = await client.query(
        `SELECT bool_and(received_quantity >= quantity) AS all_done
         FROM purchase_order_items WHERE po_id = $1`,
        [po.id]
      );
      poStatus = check[0]?.all_done ? 'received' : 'partially_received';
      await client.query(`UPDATE purchase_orders SET status = $2 WHERE id = $1`, [po.id, poStatus]);
    }

    return { ...createdGrn, items: lines, po_status: poStatus };
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'goods_receipt.create',
    entity: 'goods_receipt',
    entityId: grn.id,
    hotelId,
    meta: { grn_no: grn.grn_no, po_id: data.po_id ?? null, po_status: grn.po_status },
  });
  return grn;
}

// ==================== RECIPES & POS CONSUMPTION ====================

export async function listRecipes() {
  const { rows } = await query(
    `SELECT r.id, r.menu_item_id, mi.name AS menu_item_name, r.yield_portions,
            COALESCE(
              json_agg(json_build_object('item_id', ri.item_id, 'quantity', ri.quantity))
                FILTER (WHERE ri.item_id IS NOT NULL),
              '[]'::json
            ) AS items
     FROM recipes r
     JOIN menu_items mi ON mi.id = r.menu_item_id
     LEFT JOIN recipe_items ri ON ri.recipe_id = r.id
     GROUP BY r.id, mi.name
     ORDER BY mi.name`
  );
  return rows;
}

export async function createRecipe(data, actor) {
  let recipe;
  try {
    recipe = await tx(async (client) => {
      const { rows } = await client.query(
        `INSERT INTO recipes (menu_item_id, yield_portions)
         VALUES ($1, $2)
         RETURNING id, menu_item_id, yield_portions`,
        [data.menu_item_id, data.yield_portions]
      );
      const r = rows[0];
      for (const item of data.items) {
        await client.query(
          `INSERT INTO recipe_items (recipe_id, item_id, quantity) VALUES ($1,$2,$3)`,
          [r.id, item.item_id, round3(item.quantity)]
        );
      }
      return { ...r, items: data.items };
    });
  } catch (err) {
    mapUnique(err, 'Recipe already exists for this menu item');
  }
  await writeAuditLog({
    actorId: actor.id,
    action: 'recipe.create',
    entity: 'recipe',
    entityId: recipe.id,
    meta: { menu_item_id: data.menu_item_id },
  });
  return recipe;
}

export async function updateRecipe(id, data, actor) {
  const recipe = await tx(async (client) => {
    const { rows } = await client.query(
      `SELECT id, menu_item_id, yield_portions FROM recipes WHERE id = $1`, [id]
    );
    const existing = rows[0];
    if (!existing) throw new AppError(404, 'Recipe not found');

    const { rows: updated } = await client.query(
      `UPDATE recipes SET yield_portions = $2 WHERE id = $1 RETURNING id, menu_item_id, yield_portions`,
      [id, data.yield_portions ?? existing.yield_portions]
    );
    if (data.items) {
      await client.query(`DELETE FROM recipe_items WHERE recipe_id = $1`, [id]);
      for (const item of data.items) {
        await client.query(
          `INSERT INTO recipe_items (recipe_id, item_id, quantity) VALUES ($1,$2,$3)`,
          [id, item.item_id, round3(item.quantity)]
        );
      }
    }
    return { ...updated[0], items: data.items };
  });
  await writeAuditLog({
    actorId: actor.id,
    action: 'recipe.update',
    entity: 'recipe',
    entityId: id,
    meta: { updatedFields: Object.keys(data) },
  });
  return recipe;
}

export async function deleteRecipe(id, actor) {
  const { rowCount } = await query(`DELETE FROM recipes WHERE id = $1`, [id]);
  if (rowCount === 0) throw new AppError(404, 'Recipe not found');
  await writeAuditLog({
    actorId: actor.id,
    action: 'recipe.delete',
    entity: 'recipe',
    entityId: id,
  });
}

export async function handlePosItemSoldEvent(event) {
  const hotelId = event.hotel_id;
  const { order_id, business_date, items = [] } = event.payload || {};
  if (!hotelId || !order_id || items.length === 0) return { deducted: 0, missing_recipes: [] };

  return tx(async (client) => {
    const { rows: storeRows } = await client.query(
      `SELECT id FROM stores
       WHERE hotel_id = $1 AND is_active = TRUE
       ORDER BY CASE store_type WHEN 'kitchen' THEN 1 WHEN 'main' THEN 2 ELSE 3 END
       LIMIT 1`,
      [hotelId]
    );
    const store = storeRows[0];
    if (!store) return { deducted: 0, missing_recipes: items.map((i) => i.menu_item_id) };

    const missingRecipes = [];
    let deducted = 0;
    for (const sold of items) {
      const { rows: recipeRows } = await client.query(
        `SELECT r.id, r.yield_portions
         FROM recipes r WHERE r.menu_item_id = $1`,
        [sold.menu_item_id]
      );
      if (recipeRows.length === 0) {
        missingRecipes.push(sold.menu_item_id);
        continue;
      }
      const recipe = recipeRows[0];
      const { rows: rItems } = await client.query(
        `SELECT item_id, quantity FROM recipe_items WHERE recipe_id = $1 ORDER BY item_id ASC`,
        [recipe.id]
      );
      for (const ri of rItems) {
        const useQty = round3((Number(ri.quantity) / Number(recipe.yield_portions)) * Number(sold.quantity));
        const mov = await applyStockMovementInTx(client, {
          hotelId,
          storeId: store.id,
          itemId: ri.item_id,
          movementType: 'consumption',
          quantityDelta: -useQty,
          refType: 'pos_order_item',
          refId: `${order_id}:${sold.menu_item_id}`,
          businessDate: business_date,
        });
        if (!mov.skipped) deducted += 1;
      }
    }
    return { deducted, missing_recipes: missingRecipes };
  });
}

// ==================== VALUATION, ALERTS, RECONCILIATION ====================

export async function getStockValuation(hotelId, storeId = null) {
  await ensureHotel({ query }, hotelId);
  const params = [hotelId];
  let storeFilter = '';
  if (storeId) {
    params.push(storeId);
    storeFilter = 'AND sl.store_id = $2';
  }
  const { rows } = await query(
    `SELECT sl.store_id, s.name AS store_name, si.category,
            SUM(sl.quantity * sl.avg_cost)::numeric(14,2) AS total_value,
            count(*)::int AS item_count
     FROM stock_levels sl
     JOIN stores s ON s.id = sl.store_id
     JOIN stock_items si ON si.id = sl.item_id
     WHERE s.hotel_id = $1 ${storeFilter}
     GROUP BY sl.store_id, s.name, si.category
     ORDER BY s.name, si.category NULLS FIRST`,
    params
  );
  const grandTotal = round2(rows.reduce((sum, r) => sum + Number(r.total_value), 0));
  return { total_value: grandTotal, breakdown: rows };
}

export async function getReorderAlerts(targetHotelId = null) {
  const { rows } = await query(
    `SELECT s.hotel_id, sl.store_id, s.name AS store_name, sl.item_id, si.name AS item_name,
            sl.quantity, sl.reorder_level, sl.par_level
     FROM stock_levels sl
     JOIN stores s ON s.id = sl.store_id
     JOIN stock_items si ON si.id = sl.item_id
     WHERE ($1::uuid IS NULL OR s.hotel_id = $1::uuid)
       AND sl.reorder_level > 0
       AND sl.quantity <= sl.reorder_level
     ORDER BY s.hotel_id, s.name, si.name`,
    [targetHotelId]
  );
  return rows;
}

export async function getExpiryAlerts(hotelId, days = 30) {
  const hotel = await ensureHotel({ query }, hotelId);
  const today = getHotelLocalDate(hotel.timezone);
  const until = addDays(today, days);
  const { rows } = await query(
    `SELECT gri.id, gr.grn_no, gr.store_id, gri.item_id, si.name AS item_name,
            gri.quantity, gri.batch_no, gri.expiry_date::text AS expiry_date
     FROM goods_receipt_items gri
     JOIN goods_receipts gr ON gr.id = gri.grn_id
     JOIN stock_items si ON si.id = gri.item_id
     WHERE gr.hotel_id = $1
       AND si.is_perishable = TRUE
       AND gri.expiry_date IS NOT NULL
       AND gri.expiry_date BETWEEN $2::date AND $3::date
     ORDER BY gri.expiry_date ASC`,
    [hotelId, today, until]
  );
  return { from: today, to: until, data: rows };
}

export async function reconcileStockLevels(targetHotelId = null) {
  const { rows } = await query(
    `SELECT sl.store_id, s.hotel_id, sl.item_id,
            sl.quantity AS cached_qty,
            COALESCE(SUM(sm.quantity), 0)::numeric(14,3) AS ledger_qty
     FROM stock_levels sl
     JOIN stores s ON s.id = sl.store_id
     LEFT JOIN stock_movements sm ON sm.store_id = sl.store_id AND sm.item_id = sl.item_id
     WHERE ($1::uuid IS NULL OR s.hotel_id = $1::uuid)
     GROUP BY sl.store_id, s.hotel_id, sl.item_id, sl.quantity
     HAVING sl.quantity <> COALESCE(SUM(sm.quantity), 0)::numeric(14,3)`,
    [targetHotelId]
  );
  return { mismatches: rows };
}
