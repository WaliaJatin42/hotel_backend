import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../src/app.js';
import { pool, query } from '../src/database/db.js';
import { addDays, getHotelLocalDate } from '../src/common/dates.js';
import {
  handlePosItemSoldEvent,
  reconcileStockLevels,
} from '../src/modules/procurement/procurement.service.js';
import {
  handleNotificationEvent,
  processQueuedNotifications,
} from '../src/modules/notifications/notifications.service.js';
import {
  clearCustomNotificationAdapters,
  registerNotificationAdapter,
  signNotificationWebhook,
  signUnsubscribeToken,
} from '../src/modules/notifications/providers.js';
import { renderTemplate } from '../src/modules/notifications/template-engine.js';

const RUN_TAG = `p${Date.now().toString().slice(-6)}`;
const HOTEL_A_CODE = `S${RUN_TAG}`.slice(0, 10).toUpperCase();
const HOTEL_B_CODE = `T${RUN_TAG}`.slice(0, 10).toUpperCase();
const TODAY = getHotelLocalDate('Asia/Kolkata');

let superToken;
let poOfficerId;
let poOfficerToken;
let approverId;
let approverToken;
let poRoleId;
let approverRoleId;
let hotelAId;
let hotelBId;
let vendorId;
let mainStoreId;
let kitchenStoreId;
let hotelBStoreId;
let itemId;
let item2Id;
let outletId;
let menuItemId;
let recipeId;
let guestId;
let tplGlobalId;
let tplHotelId;
let createdRuleIds = [];
let createdProviderIds = [];

async function cleanup() {
  clearCustomNotificationAdapters();
  const hIds = [hotelAId, hotelBId].filter(Boolean);
  if (hIds.length > 0) {
    await query('DELETE FROM outbox_events WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM in_app_notifications WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM notifications WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM notification_rules WHERE id = ANY($1::uuid[])', [createdRuleIds]);
    await query('DELETE FROM notification_templates WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM notification_providers WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM goods_receipt_items WHERE grn_id IN (SELECT id FROM goods_receipts WHERE hotel_id = ANY($1::uuid[]))', [hIds]);
    await query('DELETE FROM goods_receipts WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM purchase_order_items WHERE po_id IN (SELECT id FROM purchase_orders WHERE hotel_id = ANY($1::uuid[]))', [hIds]);
    await query('DELETE FROM purchase_orders WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM purchase_requisition_items WHERE requisition_id IN (SELECT id FROM purchase_requisitions WHERE hotel_id = ANY($1::uuid[]))', [hIds]);
    await query('DELETE FROM purchase_requisitions WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM stock_count_lines WHERE count_id IN (SELECT id FROM stock_counts WHERE hotel_id = ANY($1::uuid[]))', [hIds]);
    await query('DELETE FROM stock_counts WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM stock_transfer_items WHERE transfer_id IN (SELECT id FROM stock_transfers WHERE from_store_id IN (SELECT id FROM stores WHERE hotel_id = ANY($1::uuid[])))', [hIds]);
    await query('DELETE FROM stock_transfers WHERE from_store_id IN (SELECT id FROM stores WHERE hotel_id = ANY($1::uuid[]))', [hIds]);
    await query('DELETE FROM stock_movements WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    if (recipeId) await query('DELETE FROM recipes WHERE id = $1', [recipeId]);
    await query('DELETE FROM outlets WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM stock_levels WHERE store_id IN (SELECT id FROM stores WHERE hotel_id = ANY($1::uuid[]))', [hIds]);
    await query('DELETE FROM stores WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM document_counters WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM hotels WHERE id = ANY($1::uuid[])', [hIds]);
  }
  if (tplGlobalId) await query('DELETE FROM notification_templates WHERE id = $1', [tplGlobalId]);
  if (tplHotelId) await query('DELETE FROM notification_templates WHERE id = $1', [tplHotelId]);
  if (createdProviderIds.length > 0) {
    await query('DELETE FROM notification_providers WHERE id = ANY($1::uuid[])', [createdProviderIds]);
  }
  const iIds = [itemId, item2Id].filter(Boolean);
  if (iIds.length > 0) await query('DELETE FROM stock_items WHERE id = ANY($1::uuid[])', [iIds]);
  if (vendorId) await query('DELETE FROM vendors WHERE id = $1', [vendorId]);
  await query('DELETE FROM suppression_list WHERE address LIKE $1', [`%${RUN_TAG}%`]);
  if (guestId) await query('DELETE FROM guests WHERE id = $1', [guestId]);
  const uIds = [poOfficerId, approverId].filter(Boolean);
  if (uIds.length > 0) {
    await query('DELETE FROM device_tokens WHERE user_id = ANY($1::uuid[])', [uIds]);
    await query('DELETE FROM users WHERE id = ANY($1::uuid[])', [uIds]);
  }
  const rIds = [poRoleId, approverRoleId].filter(Boolean);
  if (rIds.length > 0) await query('DELETE FROM roles WHERE id = ANY($1::uuid[])', [rIds]);
  await query('DELETE FROM audit_logs WHERE meta::text LIKE $1', [`%${RUN_TAG}%`]);
  await query('DELETE FROM refresh_tokens WHERE revoked_at IS NOT NULL');
}

describe('Domains 10 & 11: Procurement, Stock, and Notifications', () => {
  beforeAll(async () => {
    const loginRes = await request(app)
      .post('/auth/login')
      .send({ email: process.env.SUPERADMIN_EMAIL, password: process.env.SUPERADMIN_PASSWORD });
    superToken = loginRes.body.accessToken;

    hotelAId = (await request(app)
      .post('/hotels')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: `Stock Hotel A ${RUN_TAG}`, code: HOTEL_A_CODE, timezone: 'Asia/Kolkata', currency_code: 'INR' })).body.data.id;

    hotelBId = (await request(app)
      .post('/hotels')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: `Stock Hotel B ${RUN_TAG}`, code: HOTEL_B_CODE, timezone: 'Asia/Kolkata', currency_code: 'INR' })).body.data.id;

    // Set PO approval threshold to 500
    const setRes = await request(app)
      .put(`/hotels/${hotelAId}/settings`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ po_approval_threshold: 500 });
    expect(setRes.status).toBe(200);

    vendorId = (await request(app)
      .post('/vendors')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: `FreshFoods ${RUN_TAG}`, category: 'food', email: `vendor_${RUN_TAG}@example.com` })).body.data.id;

    mainStoreId = (await request(app)
      .post(`/hotels/${hotelAId}/stores`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: 'Main Store', store_type: 'main' })).body.data.id;

    kitchenStoreId = (await request(app)
      .post(`/hotels/${hotelAId}/stores`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: 'Kitchen Store', store_type: 'kitchen' })).body.data.id;

    hotelBStoreId = (await request(app)
      .post(`/hotels/${hotelBId}/stores`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: 'Hotel B Store', store_type: 'main' })).body.data.id;

    itemId = (await request(app)
      .post('/stock-items')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ sku: `FLR-${RUN_TAG}`, name: `Flour ${RUN_TAG}`, category: 'grain', base_uom: 'g', is_perishable: true })).body.data.id;

    item2Id = (await request(app)
      .post('/stock-items')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ sku: `SUG-${RUN_TAG}`, name: `Sugar ${RUN_TAG}`, category: 'grain', base_uom: 'g' })).body.data.id;

    await request(app)
      .put(`/stock-items/${itemId}/conversions`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ conversions: [{ uom: 'kg', factor: 1000 }] });

    // Roles & users for PO maker-checker test
    poRoleId = (await request(app)
      .post('/roles')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: `POOfficer_${RUN_TAG}`, permissions: ['purchase_order.read', 'purchase_order.create', 'purchase_order.approve', 'stock.read'] })).body.data.id;

    approverRoleId = (await request(app)
      .post('/roles')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: `FinCtrl_${RUN_TAG}`, permissions: ['purchase_order.read', 'purchase_order.approve', 'purchase_order.send'] })).body.data.id;

    poOfficerId = (await request(app)
      .post('/users')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ email: `po_${RUN_TAG}@example.com`, password: 'Password123!', name: 'PO Officer' })).body.data.id;
    await request(app)
      .put(`/users/${poOfficerId}/roles`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ assignments: [{ roleId: poRoleId, hotelId: hotelAId }] });

    approverId = (await request(app)
      .post('/users')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ email: `fin_${RUN_TAG}@example.com`, password: 'Password123!', name: 'Finance Controller' })).body.data.id;
    await request(app)
      .put(`/users/${approverId}/roles`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ assignments: [{ roleId: approverRoleId, hotelId: hotelAId }] });

    const [lp, lf] = await Promise.all([
      request(app).post('/auth/login').send({ email: `po_${RUN_TAG}@example.com`, password: 'Password123!' }),
      request(app).post('/auth/login').send({ email: `fin_${RUN_TAG}@example.com`, password: 'Password123!' }),
    ]);
    poOfficerToken = lp.body.accessToken;
    approverToken = lf.body.accessToken;

    // Outlet + menu item + recipe for POS consumption test
    outletId = (await request(app)
      .post(`/hotels/${hotelAId}/outlets`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ code: 'KITCH', name: 'Cafe', outlet_type: 'cafe' })).body.data.id;

    menuItemId = (await request(app)
      .post(`/hotels/${hotelAId}/outlets/${outletId}/menu-items`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ code: 'ROTI', name: 'Tandoori Roti', price: 60 })).body.data.id;

    recipeId = (await request(app)
      .post('/recipes')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ menu_item_id: menuItemId, yield_portions: 1, items: [{ item_id: itemId, quantity: 50 }] })).body.data.id;

    // Guest for notification tests
    const gRes = await request(app)
      .post('/guests')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ first_name: 'Neha', last_name: 'Verma', email: `neha_${RUN_TAG}@example.com`, language: 'hi' });
    guestId = gRes.body.data.id;
  }, 30_000);

  afterAll(async () => {
    await cleanup();
    await pool.end();
  }, 30_000);

  it('Procurement: weighted average cost, parallel last-unit race, maker-checker PO, partial receipts, counts & transfer', async () => {
    // 1. Two receipts -> weighted avg cost: (100*10 + 100*20)/200 = 15
    const r1 = await request(app)
      .post(`/hotels/${hotelAId}/goods-receipts`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        vendor_id: vendorId,
        store_id: mainStoreId,
        items: [{ item_id: item2Id, quantity: 100, unit_cost: 10 }],
      });
    expect(r1.status).toBe(201);
    expect(Number(r1.body.data.items[0].new_avg_cost)).toBe(10);

    const r2 = await request(app)
      .post(`/hotels/${hotelAId}/goods-receipts`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        vendor_id: vendorId,
        store_id: mainStoreId,
        items: [{ item_id: item2Id, quantity: 100, unit_cost: 20 }],
      });
    expect(r2.status).toBe(201);
    expect(Number(r2.body.data.items[0].new_avg_cost)).toBe(15);
    expect(Number(r2.body.data.items[0].new_quantity)).toBe(200);

    // 2. Parallel issues racing for all 200 units -> exactly 1 succeeds, 1 gets 409!
    const [iss1, iss2] = await Promise.all([
      request(app)
        .post(`/hotels/${hotelAId}/stock/issue`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ store_id: mainStoreId, department: 'Kitchen', items: [{ item_id: item2Id, quantity: 200 }] }),
      request(app)
        .post(`/hotels/${hotelAId}/stock/issue`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ store_id: mainStoreId, department: 'Bakery', items: [{ item_id: item2Id, quantity: 200 }] }),
    ]);
    const statuses = [iss1.status, iss2.status].sort();
    expect(statuses).toEqual([201, 409]);

    // PO at/below threshold (400 <= 500) -> auto-approved
    const smallPo = await request(app)
      .post(`/hotels/${hotelAId}/purchase-orders`)
      .set('Authorization', `Bearer ${poOfficerToken}`)
      .send({
        vendor_id: vendorId,
        store_id: kitchenStoreId,
        items: [{ item_id: itemId, quantity: 4, uom: 'kg', unit_price: 100, tax_percent: 0 }],
      });
    expect(smallPo.status).toBe(201);
    expect(smallPo.body.data.status).toBe('approved');

    // 3. PO above threshold (1000 > 500) -> pending_approval, maker cannot approve own PO
    const poRes = await request(app)
      .post(`/hotels/${hotelAId}/purchase-orders`)
      .set('Authorization', `Bearer ${poOfficerToken}`)
      .send({
        vendor_id: vendorId,
        store_id: kitchenStoreId,
        items: [{ item_id: itemId, quantity: 10, uom: 'kg', unit_price: 100, tax_percent: 0 }],
      });
    expect(poRes.status).toBe(201);
    expect(poRes.body.data.status).toBe('pending_approval');
    const poId = poRes.body.data.id;
    const poItemId = poRes.body.data.items[0].id;

    // Creator cannot approve
    expect(
      (await request(app).post(`/hotels/${hotelAId}/purchase-orders/${poId}/approve`).set('Authorization', `Bearer ${poOfficerToken}`)).status
    ).toBe(403);

    // Separate approver approves and sends
    expect(
      (await request(app).post(`/hotels/${hotelAId}/purchase-orders/${poId}/approve`).set('Authorization', `Bearer ${approverToken}`)).status
    ).toBe(200);
    expect(
      (await request(app).post(`/hotels/${hotelAId}/purchase-orders/${poId}/send`).set('Authorization', `Bearer ${approverToken}`)).status
    ).toBe(200);

    // Cross-hotel PO read denied
    expect(
      (await request(app).get(`/hotels/${hotelBId}/purchase-orders`).set('Authorization', `Bearer ${poOfficerToken}`)).status
    ).toBe(403);

    // Partial receipt (4 kg = 4000 g via conversion!)
    const grn1 = await request(app)
      .post(`/hotels/${hotelAId}/goods-receipts`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        po_id: poId,
        vendor_id: vendorId,
        store_id: kitchenStoreId,
        items: [{ po_item_id: poItemId, item_id: itemId, quantity: 4, uom: 'kg', unit_cost: 100, batch_no: 'B1', expiry_date: addDays(TODAY, 10) }],
      });
    expect(grn1.status).toBe(201);
    expect(grn1.body.data.po_status).toBe('partially_received');
    expect(Number(grn1.body.data.items[0].quantity)).toBe(4000);

    // Cannot cancel PO once partially received
    expect(
      (await request(app).post(`/hotels/${hotelAId}/purchase-orders/${poId}/cancel`).set('Authorization', `Bearer ${superToken}`)).status
    ).toBe(409);

    // Over-receive rejected (attempting 7 kg when only 6 kg left)
    const overGrn = await request(app)
      .post(`/hotels/${hotelAId}/goods-receipts`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        po_id: poId,
        vendor_id: vendorId,
        store_id: kitchenStoreId,
        items: [{ po_item_id: poItemId, item_id: itemId, quantity: 7, uom: 'kg', unit_cost: 100 }],
      });
    expect(overGrn.status).toBe(409);

    // Complete remaining 6 kg
    const grn2 = await request(app)
      .post(`/hotels/${hotelAId}/goods-receipts`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        po_id: poId,
        vendor_id: vendorId,
        store_id: kitchenStoreId,
        items: [{ po_item_id: poItemId, item_id: itemId, quantity: 6, uom: 'kg', unit_cost: 100 }],
      });
    expect(grn2.status).toBe(201);
    expect(grn2.body.data.po_status).toBe('received');

    // Stock transfer kitchen -> main (1000 g) and receive at main
    const trfRes = await request(app)
      .post(`/hotels/${hotelAId}/stock/transfers`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ from_store_id: kitchenStoreId, to_store_id: mainStoreId, items: [{ item_id: itemId, quantity: 1000 }] });
    expect(trfRes.status).toBe(201);
    expect(trfRes.body.data.status).toBe('in_transit');

    const rcvRes = await request(app)
      .post(`/hotels/${hotelAId}/stock/transfers/${trfRes.body.data.id}/receive`)
      .set('Authorization', `Bearer ${superToken}`);
    expect(rcvRes.status).toBe(200);
    expect(rcvRes.body.data.status).toBe('received');

    // Cross-hotel store validation rejected
    expect(
      (await request(app)
        .post(`/hotels/${hotelAId}/stock/issue`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ store_id: hotelBStoreId, items: [{ item_id: itemId, quantity: 1 }] })).status
    ).toBe(400);

    // Stock count variance posting (once only!)
    const cntRes = await request(app)
      .post(`/hotels/${hotelAId}/stock-counts`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ store_id: mainStoreId });
    expect(cntRes.status).toBe(201);
    const cntId = cntRes.body.data.id;
    await request(app)
      .put(`/hotels/${hotelAId}/stock-counts/${cntId}/lines`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ lines: [{ item_id: itemId, counted_quantity: 950 }], submit: true });
    expect(
      (await request(app).post(`/hotels/${hotelAId}/stock-counts/${cntId}/post`).set('Authorization', `Bearer ${superToken}`).send({})).status
    ).toBe(200);
    expect(
      (await request(app).post(`/hotels/${hotelAId}/stock-counts/${cntId}/post`).set('Authorization', `Bearer ${superToken}`).send({})).status
    ).toBe(409);

    // Expiry alerts find batch B1
    const expRes = await request(app)
      .get(`/hotels/${hotelAId}/stock/alerts/expiry?days=30`)
      .set('Authorization', `Bearer ${superToken}`);
    expect(expRes.status).toBe(200);
    expect(expRes.body.data.some((b) => b.batch_no === 'B1')).toBe(true);
  });

  it('POS consumption idempotency & stock ledger reconciliation', async () => {
    const soldEv = {
      hotel_id: hotelAId,
      payload: {
        order_id: `ord-${RUN_TAG}`,
        business_date: TODAY,
        items: [
          { menu_item_id: menuItemId, quantity: 4 }, // 4 * 50g = 200g
          { menu_item_id: '00000000-0000-0000-0000-000000000099', quantity: 1 }, // missing recipe
        ],
      },
    };
    const res1 = await handlePosItemSoldEvent(soldEv);
    const res2 = await handlePosItemSoldEvent(soldEv); // redelivered!
    expect(res1.deducted).toBe(1);
    expect(res1.missing_recipes).toHaveLength(1);
    expect(res2.deducted).toBe(0);

    // Ledger matches cached stock_levels with zero mismatches
    const recon = await reconcileStockLevels(hotelAId);
    expect(recon.mismatches).toEqual([]);
  });

  it('Notifications: template escaping, fallback, dedupe, consent, unsubscribe, retries, webhooks, in-app', async () => {
    // Template engine HTML escaping & missing variable failure
    expect(renderTemplate('Hi {{name}}', { name: '<script>x</script>' })).toBe('Hi &lt;script&gt;x&lt;/script&gt;');
    expect(() => renderTemplate('Hi {{missing}}', {})).toThrow();

    // Provider secrets are write-only
    const provRes = await request(app)
      .put('/notification-providers')
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        hotel_id: hotelAId,
        channel: 'email',
        provider: 'mock_email',
        config: { apiKey: 'super-secret-value' },
        from_address: `noreply_${RUN_TAG}@example.com`,
      });
    expect(provRes.status).toBe(200);
    createdProviderIds.push(provRes.body.data.id);
    expect(provRes.body.data.config_encrypted).toBeUndefined();
    expect(provRes.body.data.apiKey).toBeUndefined();

    // Template fallback: hotel+en overrides global+en
    const eventKey = `promo.${RUN_TAG}`;
    const gTpl = await request(app)
      .post('/notification-templates')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ event_key: eventKey, channel: 'email', language: 'en', subject: 'Global {{guest_name}}', body: 'Global body {{unsubscribe_url}}' });
    tplGlobalId = gTpl.body.data.id;

    const hTpl = await request(app)
      .post('/notification-templates')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ hotel_id: hotelAId, event_key: eventKey, channel: 'email', language: 'en', subject: 'Hotel {{guest_name}}', body: 'Hotel body {{unsubscribe_url}}' });
    tplHotelId = hTpl.body.data.id;

    const ruleRes = await request(app)
      .put('/notification-rules')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ hotel_id: hotelAId, event_key: eventKey, channel: 'email', audience: 'guest', category: 'marketing' });
    createdRuleIds.push(ruleRes.body.data.id);

    // Without consent -> skipped
    const skipRes = await handleNotificationEvent({
      id: `e1-${RUN_TAG}`,
      hotel_id: hotelAId,
      event_type: eventKey,
      payload: { guest_id: guestId, dedupe_ref: `d1-${RUN_TAG}` },
    });
    expect(skipRes.skipped).toBe(1);

    // Grant marketing consent -> queued, duplicate event deduped
    await query(
      `INSERT INTO guest_consents (guest_id, consent_type, granted, source) VALUES ($1, 'marketing_email', TRUE, 'test')`,
      [guestId]
    );
    const q1 = await handleNotificationEvent({
      id: `e2-${RUN_TAG}`,
      hotel_id: hotelAId,
      event_type: eventKey,
      payload: { guest_id: guestId, dedupe_ref: `d2-${RUN_TAG}` },
    });
    const q2 = await handleNotificationEvent({
      id: `e2-${RUN_TAG}`,
      hotel_id: hotelAId,
      event_type: eventKey,
      payload: { guest_id: guestId, dedupe_ref: `d2-${RUN_TAG}` },
    });
    expect(q1.queued).toBe(1);
    expect(q2.queued).toBe(0);

    // Verify hotel override was picked
    const listRes = await request(app)
      .get(`/hotels/${hotelAId}/notifications?event=${eventKey}&status=queued`)
      .set('Authorization', `Bearer ${superToken}`);
    expect(listRes.body.data.length).toBe(1);
    expect(listRes.body.data[0].rendered_subject).toContain('Hotel ');

    // Provider failure -> retry then failed
    let calls = 0;
    registerNotificationAdapter('email', {
      async send() {
        calls += 1;
        if (calls === 1) throw new Error('Temp timeout');
        return { provider: 'mock_email', providerRef: `ref-${RUN_TAG}`, accepted: true };
      },
    });
    const run1 = await processQueuedNotifications(10, 3);
    expect(run1.failed).toBe(1);
    // Reset scheduled_for to simulate backoff elapsed
    await query(`UPDATE notifications SET scheduled_for = NOW() WHERE id = $1`, [listRes.body.data[0].id]);
    const run2 = await processQueuedNotifications(10, 3);
    expect(run2.sent).toBe(1);

    // Webhook signature verification & bounce auto-suppression
    const wbBody = JSON.stringify({ provider_ref: `ref-${RUN_TAG}`, event: 'bounce', error: 'Mailbox full' });
    expect(
      (await request(app).post('/webhooks/notifications/mock_email').set('x-webhook-signature', 'bad').set('Content-Type', 'application/json').send(wbBody)).status
    ).toBe(401);

    const goodSig = signNotificationWebhook(wbBody);
    const wbOk = await request(app)
      .post('/webhooks/notifications/mock_email')
      .set('x-webhook-signature', goodSig)
      .set('Content-Type', 'application/json')
      .send(wbBody);
    expect(wbOk.status).toBe(200);
    expect(wbOk.body.data.matched).toBe(true);

    // Confirm address was suppressed
    const supCheck = await handleNotificationEvent({
      id: `e3-${RUN_TAG}`,
      hotel_id: hotelAId,
      event_type: eventKey,
      payload: { guest_id: guestId, dedupe_ref: `d3-${RUN_TAG}` },
    });
    expect(supCheck.skipped).toBe(1);

    // Unsubscribe endpoint works with signed token
    const unsubToken = signUnsubscribeToken({ guestId, channel: 'email', address: `unsub_${RUN_TAG}@example.com` });
    const unsubRes = await request(app).get(`/unsubscribe/${unsubToken}`);
    expect(unsubRes.status).toBe(200);
    expect(unsubRes.body.data.unsubscribed).toBe(true);

    // In-app notifications for staff & device registration
    const inAppRule = await request(app)
      .put('/notification-rules')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ hotel_id: hotelAId, event_key: 'maintenance.critical', channel: 'in_app', audience: 'staff_user', audience_ref: poOfficerId, category: 'alert' });
    createdRuleIds.push(inAppRule.body.data.id);

    await handleNotificationEvent({
      hotel_id: hotelAId,
      event_type: 'maintenance.critical',
      payload: { wo_no: 'WO-99', title: 'Chiller down', dedupe_ref: `mc-${RUN_TAG}` },
    });
    await processQueuedNotifications(10, 3);

    const myNotifs = await request(app)
      .get('/me/notifications')
      .set('Authorization', `Bearer ${poOfficerToken}`);
    expect(myNotifs.status).toBe(200);
    expect(myNotifs.body.data.length).toBeGreaterThanOrEqual(1);
    const readRes = await request(app)
      .post(`/me/notifications/${myNotifs.body.data[0].id}/read`)
      .set('Authorization', `Bearer ${poOfficerToken}`);
    expect(readRes.status).toBe(200);

    const devRes = await request(app)
      .post('/me/devices')
      .set('Authorization', `Bearer ${poOfficerToken}`)
      .send({ platform: 'android', token: `fcm-token-${RUN_TAG}-123456` });
    expect(devRes.status).toBe(201);
  });
});
