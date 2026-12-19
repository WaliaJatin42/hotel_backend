import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../src/app.js';
import { pool, query, tx } from '../src/database/db.js';
import { addDays, getHotelLocalDate } from '../src/common/dates.js';
import { nextDocumentNumber } from '../src/common/document-counters.js';
import {
  generatePreventiveWorkOrders,
  handleMaintenanceRequestEvent,
} from '../src/modules/maintenance/maintenance.service.js';

const RUN_TAG = `m${Date.now().toString().slice(-6)}`;
const HOTEL_A_CODE = `M${RUN_TAG}`.slice(0, 10).toUpperCase();
const HOTEL_B_CODE = `P${RUN_TAG}`.slice(0, 10).toUpperCase();

const TODAY = getHotelLocalDate('Asia/Kolkata');
const D1 = addDays(TODAY, 1);
const D2 = addDays(TODAY, 2);

let superToken;
let techAToken;
let techBToken;
let techAId;
let techBId;
let techRoleId;
let waiterRoleId;
let waiterAToken;
let waiterAId;
let hotelAId;
let hotelBId;
let rtAId;
let room1Id;
let room2Id;
let planId;
let stayId;
let vendorId;
let outletAId;
let stationHotId;
let stationBarId;
let table1Id;
let table2Id;
let itemHotId;
let itemBarId;
let modGroupId;
let modExtraId;
let hallAId;

async function cleanup() {
  const hIds = [hotelAId, hotelBId].filter(Boolean);
  if (hIds.length > 0) {
    await query('DELETE FROM outbox_events WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM banquet_events WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM banquet_halls WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM table_reservations WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM pos_order_items WHERE order_id IN (SELECT id FROM pos_orders WHERE hotel_id = ANY($1::uuid[]))', [hIds]);
    await query('DELETE FROM kots WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM payments WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM pos_orders WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM outlets WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM work_order_events WHERE work_order_id IN (SELECT id FROM work_orders WHERE hotel_id = ANY($1::uuid[]))', [hIds]);
    await query('DELETE FROM work_order_parts WHERE work_order_id IN (SELECT id FROM work_orders WHERE hotel_id = ANY($1::uuid[]))', [hIds]);
    await query('DELETE FROM work_orders WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM pm_schedules WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM assets WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM document_counters WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM guest_requests WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM room_blocks WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM hk_tasks WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM hk_status_log WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM room_hk_state WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM folio_transactions WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM folios WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM stays WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM reservations WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM hotels WHERE id = ANY($1::uuid[])', [hIds]);
  }
  if (vendorId) await query('DELETE FROM vendors WHERE id = $1', [vendorId]);
  await query('DELETE FROM guests WHERE email LIKE $1', [`%${RUN_TAG}%`]);
  const uIds = [techAId, techBId, waiterAId].filter(Boolean);
  if (uIds.length > 0) await query('DELETE FROM users WHERE id = ANY($1::uuid[])', [uIds]);
  const rIds = [techRoleId, waiterRoleId].filter(Boolean);
  if (rIds.length > 0) await query('DELETE FROM roles WHERE id = ANY($1::uuid[])', [rIds]);
  await query('DELETE FROM audit_logs WHERE meta::text LIKE $1', [`%${RUN_TAG}%`]);
  await query('DELETE FROM refresh_tokens WHERE revoked_at IS NOT NULL');
}

describe('Domains 8 & 9: Maintenance, F&B, and POS', () => {
  beforeAll(async () => {
    const loginRes = await request(app)
      .post('/auth/login')
      .send({ email: process.env.SUPERADMIN_EMAIL, password: process.env.SUPERADMIN_PASSWORD });
    superToken = loginRes.body.accessToken;

    const hA = await request(app)
      .post('/hotels')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: `Maint Hotel A ${RUN_TAG}`, code: HOTEL_A_CODE, timezone: 'Asia/Kolkata', currency_code: 'INR' });
    hotelAId = hA.body.data.id;

    const hB = await request(app)
      .post('/hotels')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: `Maint Hotel B ${RUN_TAG}`, code: HOTEL_B_CODE, timezone: 'Asia/Kolkata', currency_code: 'INR' });
    hotelBId = hB.body.data.id;

    // Room type, rooms, inventory, rates for Hotel A
    const rtRes = await request(app)
      .post(`/hotels/${hotelAId}/room-types`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ code: `DLX${RUN_TAG}`.slice(0, 10), name: 'Deluxe', base_occupancy: 2, max_adults: 2, max_children: 1, max_occupancy: 3 });
    rtAId = rtRes.body.data.id;

    const r1 = await request(app)
      .post(`/hotels/${hotelAId}/rooms`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ room_type_id: rtAId, room_number: '101' });
    room1Id = r1.body.data.id;

    const r2 = await request(app)
      .post(`/hotels/${hotelAId}/rooms`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ room_type_id: rtAId, room_number: '102' });
    room2Id = r2.body.data.id;

    // Tax rule for food (5% GST exclusive)
    await request(app)
      .post(`/hotels/${hotelAId}/tax-rules`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: 'GST Food', rate_percent: 5, applies_to: 'food', is_inclusive: false, valid_from: '2025-01-01' });

    // Create checked-in stay for charge-to-room test
    const rpRes = await request(app)
      .post(`/hotels/${hotelAId}/rate-plans`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ code: `EP${RUN_TAG}`.slice(0, 10), name: 'Room Only', meal_plan: 'EP' });
    planId = rpRes.body.data.id;

    await request(app)
      .put(`/hotels/${hotelAId}/rate-plans/${planId}/room-types`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ roomTypeIds: [rtAId] });

    await request(app)
      .post(`/hotels/${hotelAId}/inventory/generate`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ from: TODAY, to: addDays(TODAY, 5) });

    const seasonRes = await request(app)
      .post(`/hotels/${hotelAId}/seasons`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: 'Base', start_date: TODAY, end_date: addDays(TODAY, 5), priority: 1 });
    await request(app)
      .put(`/hotels/${hotelAId}/seasons/${seasonRes.body.data.id}/rates`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ rates: [{ rate_plan_id: planId, room_type_id: rtAId, base_rate: 4000, extra_adult_rate: 0, extra_child_rate: 0 }] });
    await request(app)
      .post(`/hotels/${hotelAId}/daily-rates/generate`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ from: TODAY, to: addDays(TODAY, 5) });

    const wi = await request(app)
      .post(`/hotels/${hotelAId}/stays/walk-in`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        room_type_id: rtAId,
        rate_plan_id: planId,
        room_id: room1Id,
        check_out: D2,
        adults: 2,
        contact_name: 'POS Guest',
        contact_email: `pos_${RUN_TAG}@example.com`,
      });
    expect(wi.status).toBe(201);
    stayId = wi.body.data.stay.id;

    // Roles and users for RBAC / own-order tests
    const techRole = await request(app)
      .post('/roles')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: `Tech_${RUN_TAG}`, permissions: ['work_order.read', 'work_order.complete'] });
    techRoleId = techRole.body.data.id;

    const waiterRole = await request(app)
      .post('/roles')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: `Waiter_${RUN_TAG}`, permissions: ['pos_order.read', 'pos_order.create', 'pos_order.edit'] });
    waiterRoleId = waiterRole.body.data.id;

    const tA = await request(app)
      .post('/users')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ email: `techa_${RUN_TAG}@example.com`, password: 'Password123!', name: 'Tech A' });
    techAId = tA.body.data.id;
    const r1Assign = await request(app)
      .put(`/users/${techAId}/roles`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ assignments: [{ roleId: techRoleId, hotelId: hotelAId }] });
    expect(r1Assign.status).toBe(200);

    const tB = await request(app)
      .post('/users')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ email: `techb_${RUN_TAG}@example.com`, password: 'Password123!', name: 'Tech B' });
    techBId = tB.body.data.id;
    const r2Assign = await request(app)
      .put(`/users/${techBId}/roles`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ assignments: [{ roleId: techRoleId, hotelId: hotelAId }] });
    expect(r2Assign.status).toBe(200);

    const wA = await request(app)
      .post('/users')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ email: `waitera_${RUN_TAG}@example.com`, password: 'Password123!', name: 'Waiter A' });
    waiterAId = wA.body.data.id;
    const r3Assign = await request(app)
      .put(`/users/${waiterAId}/roles`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ assignments: [{ roleId: waiterRoleId, hotelId: hotelAId }] });
    expect(r3Assign.status).toBe(200);

    const [la, lb, lw] = await Promise.all([
      request(app).post('/auth/login').send({ email: `techa_${RUN_TAG}@example.com`, password: 'Password123!' }),
      request(app).post('/auth/login').send({ email: `techb_${RUN_TAG}@example.com`, password: 'Password123!' }),
      request(app).post('/auth/login').send({ email: `waitera_${RUN_TAG}@example.com`, password: 'Password123!' }),
    ]);
    techAToken = la.body.accessToken;
    techBToken = lb.body.accessToken;
    waiterAToken = lw.body.accessToken;

    // Setup outlet, stations, menu, modifiers, tables, banquet hall
    const outRes = await request(app)
      .post(`/hotels/${hotelAId}/outlets`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ code: `REST`, name: 'Main Restaurant', outlet_type: 'restaurant', tax_applies_to: 'food' });
    outletAId = outRes.body.data.id;

    const sHot = await request(app)
      .post(`/hotels/${hotelAId}/outlets/${outletAId}/stations`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: 'Hot Kitchen', printer_ref: 'PRN-1' });
    stationHotId = sHot.body.data.id;

    const sBar = await request(app)
      .post(`/hotels/${hotelAId}/outlets/${outletAId}/stations`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: 'Bar', printer_ref: 'PRN-2' });
    stationBarId = sBar.body.data.id;

    const t1 = await request(app)
      .post(`/hotels/${hotelAId}/outlets/${outletAId}/tables`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ table_no: 'T1', seats: 4, section: 'Main' });
    table1Id = t1.body.data.id;

    const t2 = await request(app)
      .post(`/hotels/${hotelAId}/outlets/${outletAId}/tables`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ table_no: 'T2', seats: 4, section: 'Main' });
    table2Id = t2.body.data.id;

    const ih = await request(app)
      .post(`/hotels/${hotelAId}/outlets/${outletAId}/menu-items`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ code: 'PANEER', name: 'Paneer Tikka', price: 300, station_id: stationHotId, dietary_tags: ['veg'] });
    itemHotId = ih.body.data.id;

    const ib = await request(app)
      .post(`/hotels/${hotelAId}/outlets/${outletAId}/menu-items`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ code: 'MOJITO', name: 'Mint Mojito', price: 200, station_id: stationBarId, dietary_tags: ['veg'] });
    itemBarId = ib.body.data.id;

    const mg = await request(app)
      .post(`/hotels/${hotelAId}/outlets/${outletAId}/modifier-groups`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: 'Add-ons', min_select: 0, max_select: 1 });
    modGroupId = mg.body.data.id;

    const md = await request(app)
      .post(`/hotels/${hotelAId}/outlets/${outletAId}/modifier-groups/${modGroupId}/modifiers`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: 'Extra Cheese', price_delta: 50 });
    modExtraId = md.body.data.id;

    await request(app)
      .put(`/hotels/${hotelAId}/outlets/${outletAId}/menu-items/${itemHotId}/modifier-groups`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ group_ids: [modGroupId] });

    const bh = await request(app)
      .post(`/hotels/${hotelAId}/banquet-halls`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: 'Grand Ballroom', capacity: 250 });
    hallAId = bh.body.data.id;
  }, 30_000);

  afterAll(async () => {
    await cleanup();
    await pool.end();
  }, 30_000);

  it('document_counters produces 100 distinct gapless numbers under parallel load', async () => {
    const period = `TEST-${RUN_TAG}`;
    const nums = await Promise.all(
      Array.from({ length: 100 }, () =>
        tx((client) => nextDocumentNumber(client, hotelAId, 'WO', period))
      )
    );
    const sorted = [...nums].sort((a, b) => a - b);
    expect(new Set(nums).size).toBe(100);
    expect(sorted[0]).toBe(1);
    expect(sorted[99]).toBe(100);
  });

  it('Maintenance: workflow, own-order enforcement, room block release, read-only after verify, cross-hotel denial', async () => {
    const vRes = await request(app)
      .post('/vendors')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: `AC Vendor ${RUN_TAG}`, category: 'hvac' });
    expect(vRes.status).toBe(201);
    vendorId = vRes.body.data.id;

    const aRes = await request(app)
      .post(`/hotels/${hotelAId}/assets`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        asset_tag: `AC-${RUN_TAG}`,
        name: 'Split AC 102',
        room_id: room2Id,
        vendor_id: vendorId,
        warranty_expiry: addDays(TODAY, 15),
      });
    expect(aRes.status).toBe(201);
    const assetId = aRes.body.data.id;

    // Cross-hotel room rejection
    const crossAsset = await request(app)
      .post(`/hotels/${hotelBId}/assets`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ asset_tag: `BAD-${RUN_TAG}`, name: 'Wrong Hotel Asset', room_id: room2Id });
    expect(crossAsset.status).toBe(400);

    // Warranty alert finds expiring asset within 30 days
    const waRes = await request(app)
      .get(`/hotels/${hotelAId}/assets/alerts/warranty?days=30`)
      .set('Authorization', `Bearer ${superToken}`);
    expect(waRes.status).toBe(200);
    expect(waRes.body.data.some((a) => a.id === assetId)).toBe(true);

    // Create WO with room block on room2
    const woRes = await request(app)
      .post(`/hotels/${hotelAId}/work-orders`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        title: 'AC Not Cooling',
        room_id: room2Id,
        asset_id: assetId,
        category: 'hvac',
        priority: 'high',
        blocks_room: true,
        block_from: D1,
        block_to: D2,
      });
    expect(woRes.status).toBe(201);
    const woId = woRes.body.data.id;
    const blockId = woRes.body.data.room_block_id;
    expect(blockId).toBeTruthy();

    // Invalid transition open -> verified
    const badTrans = await request(app)
      .post(`/hotels/${hotelAId}/work-orders/${woId}/verify`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({});
    expect(badTrans.status).toBe(409);

    // Assign to Tech A
    const assignRes = await request(app)
      .post(`/hotels/${hotelAId}/work-orders/${woId}/assign`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ assigned_to: techAId });
    expect(assignRes.status).toBe(200);
    expect(assignRes.body.data.status).toBe('assigned');

    // Tech B cannot start Tech A's WO
    const deniedStart = await request(app)
      .post(`/hotels/${hotelAId}/work-orders/${woId}/start`)
      .set('Authorization', `Bearer ${techBToken}`);
    expect(deniedStart.status).toBe(403);

    // Tech A cannot access Hotel B
    const crossHotel = await request(app)
      .get(`/hotels/${hotelBId}/work-orders`)
      .set('Authorization', `Bearer ${techAToken}`);
    expect(crossHotel.status).toBe(403);

    // Tech A starts, adds part, completes
    expect(
      (await request(app).post(`/hotels/${hotelAId}/work-orders/${woId}/start`).set('Authorization', `Bearer ${techAToken}`)).status
    ).toBe(200);

    const partRes = await request(app)
      .post(`/hotels/${hotelAId}/work-orders/${woId}/parts`)
      .set('Authorization', `Bearer ${techAToken}`)
      .send({ description: 'Capacitor', quantity: 2, unit_cost: 250 });
    expect(partRes.status).toBe(201);
    expect(Number(partRes.body.data.cost_parts)).toBe(500);

    expect(
      (await request(app)
        .post(`/hotels/${hotelAId}/work-orders/${woId}/complete`)
        .set('Authorization', `Bearer ${techAToken}`)
        .send({ resolution_notes: 'Replaced capacitor', labour_minutes: 45, cost_labour: 300 })).status
    ).toBe(200);

    // Verify releases linked room block
    const verRes = await request(app)
      .post(`/hotels/${hotelAId}/work-orders/${woId}/verify`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ comment: 'Checked cooling' });
    expect(verRes.status).toBe(200);
    expect(verRes.body.data.room_block_released).toBe(true);

    const { rows: blkRows } = await query('SELECT status FROM room_blocks WHERE id = $1', [blockId]);
    expect(blkRows[0].status).toBe('released');

    // Verified WO is read-only
    const editAfter = await request(app)
      .patch(`/hotels/${hotelAId}/work-orders/${woId}`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ title: 'Should fail' });
    expect(editAfter.status).toBe(409);

    const partAfter = await request(app)
      .post(`/hotels/${hotelAId}/work-orders/${woId}/parts`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ description: 'Late part', quantity: 1, unit_cost: 10 });
    expect(partAfter.status).toBe(409);

    // Asset history sums costs
    const histRes = await request(app)
      .get(`/hotels/${hotelAId}/assets/${assetId}/history`)
      .set('Authorization', `Bearer ${superToken}`);
    expect(histRes.status).toBe(200);
    expect(histRes.body.data.costs.parts).toBe(500);
    expect(histRes.body.data.costs.labour).toBe(300);
    expect(histRes.body.data.costs.total).toBe(800);
  });

  it('PM schedule duplicate generation & guest request outbox idempotency', async () => {
    const pmRes = await request(app)
      .post(`/hotels/${hotelAId}/pm-schedules`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        title: 'Monthly Filter Clean',
        category: 'hvac',
        frequency_unit: 'month',
        frequency_value: 1,
        next_due_date: TODAY,
        lead_days: 3,
      });
    expect(pmRes.status).toBe(201);
    const pmId = pmRes.body.data.id;

    const first = await generatePreventiveWorkOrders(hotelAId);
    const second = await generatePreventiveWorkOrders(hotelAId);
    expect(first.created).toBe(1);
    expect(second.created).toBe(0);

    const { rowCount } = await query('SELECT 1 FROM work_orders WHERE pm_schedule_id = $1', [pmId]);
    expect(rowCount).toBe(1);

    // Outbox event consumer idempotency
    const grRes = await request(app)
      .post(`/hotels/${hotelAId}/guest-requests`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ stay_id: stayId, room_id: room1Id, category: 'maintenance', priority: 'high', description: 'Bulb flickering' });
    expect(grRes.status).toBe(201);
    const grId = grRes.body.data.id;

    const ev = { hotel_id: hotelAId, payload: { guest_request_id: grId, room_id: room1Id, priority: 'high' } };
    await handleMaintenanceRequestEvent(ev);
    await handleMaintenanceRequestEvent(ev);
    const { rowCount: woCnt } = await query(
      `SELECT 1 FROM work_orders WHERE hotel_id = $1 AND source = 'guest_request' AND source_ref = $2`,
      [hotelAId, grId]
    );
    expect(woCnt).toBe(1);
  });

  it('POS: snapshot pricing, table conflict, KOT grouping, void cancels KOT, bill tax & settle, charge-to-room idempotency', async () => {
    // Open dine-in order on Table 1
    const o1 = await request(app)
      .post(`/hotels/${hotelAId}/pos/orders`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ outlet_id: outletAId, order_type: 'dine_in', table_id: table1Id, covers: 2 });
    expect(o1.status).toBe(201);
    const orderId = o1.body.data.id;

    // Cannot open second dine-in order on same table
    const dupTable = await request(app)
      .post(`/hotels/${hotelAId}/pos/orders`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ outlet_id: outletAId, order_type: 'dine_in', table_id: table1Id, covers: 2 });
    expect(dupTable.status).toBe(409);

    // Add hot item with modifier (+50) and bar item
    const i1 = await request(app)
      .post(`/hotels/${hotelAId}/pos/orders/${orderId}/items`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ menu_item_id: itemHotId, quantity: 2, modifier_ids: [modExtraId] });
    expect(i1.status).toBe(201);
    const orderItemHotId = i1.body.data.item.id;
    expect(Number(i1.body.data.subtotal)).toBe(700); // (300 + 50) * 2

    const i2 = await request(app)
      .post(`/hotels/${hotelAId}/pos/orders/${orderId}/items`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ menu_item_id: itemBarId, quantity: 1 });
    expect(i2.status).toBe(201);
    const orderItemBarId = i2.body.data.item.id;
    expect(Number(i2.body.data.subtotal)).toBe(900); // 700 + 200

    // Menu price change does NOT alter existing order snapshot
    await request(app)
      .patch(`/hotels/${hotelAId}/outlets/${outletAId}/menu-items/${itemHotId}`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ price: 999 });

    // Send creates 1 KOT per station (Hot + Bar = 2 KOTs)
    const sendRes = await request(app)
      .post(`/hotels/${hotelAId}/pos/orders/${orderId}/send`)
      .set('Authorization', `Bearer ${superToken}`);
    expect(sendRes.status).toBe(200);
    expect(sendRes.body.data.kots.length).toBe(2);
    const barKot = sendRes.body.data.kots.find((k) => k.station_id === stationBarId);
    expect(barKot).toBeTruthy();

    // Waiter without pos_order.void gets 403
    const deniedVoid = await request(app)
      .post(`/hotels/${hotelAId}/pos/orders/${orderId}/items/${orderItemBarId}/void`)
      .set('Authorization', `Bearer ${waiterAToken}`)
      .send({ reason: 'Guest changed mind' });
    expect(deniedVoid.status).toBe(403);

    // Waiter cannot hit Hotel B
    const crossPos = await request(app)
      .get(`/hotels/${hotelBId}/pos/orders`)
      .set('Authorization', `Bearer ${waiterAToken}`);
    expect(crossPos.status).toBe(403);

    // Voiding the only item on Bar KOT cancels that KOT
    const voidRes = await request(app)
      .post(`/hotels/${hotelAId}/pos/orders/${orderId}/items/${orderItemBarId}/void`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ reason: 'Out of mint' });
    expect(voidRes.status).toBe(200);
    expect(voidRes.body.data.kot_cancelled).toBe(true);
    expect(Number(voidRes.body.data.subtotal)).toBe(700); // Snapshot intact, NOT 999!

    const { rows: barKotRows } = await query('SELECT status FROM kots WHERE id = $1', [barKot.id]);
    expect(barKotRows[0].status).toBe('cancelled');

    // Discount 100 -> taxable 600, 5% GST = 30, total = 630
    const discRes = await request(app)
      .post(`/hotels/${hotelAId}/pos/orders/${orderId}/discount`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ amount: 100, reason: 'Loyalty promo' });
    expect(discRes.status).toBe(200);
    expect(Number(discRes.body.data.discount_amount)).toBe(100);
    expect(Number(discRes.body.data.tax_amount)).toBe(30);
    expect(Number(discRes.body.data.total)).toBe(630);

    // Charge to room twice -> idempotent, folio balance increases by 630 only once
    const beforeBalRes = await query(
      `SELECT COALESCE(SUM(balance), 0)::numeric(12,2) AS bal FROM folios WHERE stay_id = $1`,
      [stayId]
    );
    const balBefore = Number(beforeBalRes.rows[0].bal);

    const ctr1 = await request(app)
      .post(`/hotels/${hotelAId}/pos/orders/${orderId}/charge-to-room`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ stay_id: stayId });
    expect(ctr1.status).toBe(200);
    expect(ctr1.body.data.replayed).toBe(false);

    const ctr2 = await request(app)
      .post(`/hotels/${hotelAId}/pos/orders/${orderId}/charge-to-room`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ stay_id: stayId });
    expect(ctr2.status).toBe(200);
    expect(ctr2.body.data.replayed).toBe(true);

    const afterBalRes = await query(
      `SELECT COALESCE(SUM(balance), 0)::numeric(12,2) AS bal FROM folios WHERE stay_id = $1`,
      [stayId]
    );
    expect(Number(afterBalRes.rows[0].bal)).toBe(balBefore + 630);

    // Table 1 is now free for a new takeaway/dine-in order + direct cash settle
    const o2 = await request(app)
      .post(`/hotels/${hotelAId}/pos/orders`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ outlet_id: outletAId, order_type: 'dine_in', table_id: table1Id, covers: 1 });
    expect(o2.status).toBe(201);
    const order2Id = o2.body.data.id;
    await request(app)
      .post(`/hotels/${hotelAId}/pos/orders/${order2Id}/items`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ menu_item_id: itemBarId, quantity: 1 });
    const settleRes = await request(app)
      .post(`/hotels/${hotelAId}/pos/orders/${order2Id}/settle`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ method: 'cash' });
    expect(settleRes.status).toBe(200);
    expect(settleRes.body.data.order.status).toBe('paid');
    expect(settleRes.body.data.payment.pos_order_id).toBe(order2Id);

    // Confirm pos.item_sold outbox event was emitted
    const { rowCount: soldEvents } = await query(
      `SELECT 1 FROM outbox_events WHERE hotel_id = $1 AND event_type = 'pos.item_sold'`,
      [hotelAId]
    );
    expect(soldEvents).toBeGreaterThanOrEqual(1);
    expect(orderItemHotId).toBeTruthy();
  });

  it('Table reservations & banquet halls reject overlapping bookings with 409', async () => {
    const start = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
    const end = new Date(Date.now() + 26 * 60 * 60_000).toISOString();

    const tr1 = await request(app)
      .post(`/hotels/${hotelAId}/table-reservations`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        outlet_id: outletAId,
        table_id: table2Id,
        contact_name: 'Alice',
        party_size: 4,
        starts_at: start,
        ends_at: end,
      });
    expect(tr1.status).toBe(201);

    const tr2 = await request(app)
      .post(`/hotels/${hotelAId}/table-reservations`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        outlet_id: outletAId,
        table_id: table2Id,
        contact_name: 'Bob',
        party_size: 2,
        starts_at: start,
        ends_at: end,
      });
    expect(tr2.status).toBe(409);
    expect(tr2.body.details?.suggested_slot).toBeTruthy();

    const be1 = await request(app)
      .post(`/hotels/${hotelAId}/banquet-events`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        hall_id: hallAId,
        name: 'Wedding Reception',
        starts_at: start,
        ends_at: end,
        expected_guests: 200,
        status: 'confirmed',
      });
    expect(be1.status).toBe(201);

    const be2 = await request(app)
      .post(`/hotels/${hotelAId}/banquet-events`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        hall_id: hallAId,
        name: 'Corporate Gala',
        starts_at: start,
        ends_at: end,
        expected_guests: 100,
        status: 'tentative',
      });
    expect(be2.status).toBe(409);
  });
});
