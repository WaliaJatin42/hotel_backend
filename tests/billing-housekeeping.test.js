import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../src/app.js';
import { pool, query } from '../src/database/db.js';
import { addDays, getHotelLocalDate } from '../src/common/dates.js';
import { signWebhookPayload } from '../src/modules/billing/payment-gateway.js';
import {
  handleStayCheckedInEvent,
  reconcileFolioBalances,
} from '../src/modules/billing/billing.service.js';
import { handleCheckoutHkEvent } from '../src/modules/housekeeping/housekeeping.service.js';

const RUN_TAG = `b${Date.now().toString().slice(-6)}`;
const HOTEL_A_CODE = `J${RUN_TAG}`.slice(0, 10).toUpperCase();
const HOTEL_B_CODE = `K${RUN_TAG}`.slice(0, 10).toUpperCase();

const TODAY = getHotelLocalDate('Asia/Kolkata');
const D1 = addDays(TODAY, 1);
const D2 = addDays(TODAY, 2);

let superToken;
let attAToken;
let attBToken;
let attAId;
let attBId;
let attRoleId;
let hotelAId;
let hotelBId;
let rtAId;
let room1Id;
let room2Id;
let planId;
let stayId;
let folio1Id;
let folio2Id;
let foodCodeId;

async function cleanup() {
  const hIds = [hotelAId, hotelBId].filter(Boolean);
  if (hIds.length > 0) {
    await query('DELETE FROM outbox_events WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM lost_found_items WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM linen_movements WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM linen_items WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM room_blocks WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM hk_tasks WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM hk_status_log WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM room_hk_state WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM night_audit_runs WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM invoices WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM invoice_sequences WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM refunds WHERE payment_id IN (SELECT id FROM payments WHERE hotel_id = ANY($1::uuid[]))', [hIds]);
    await query('DELETE FROM payments WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM folio_transactions WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM folios WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM key_cards WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM room_moves WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM stays WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM reservations WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM hotels WHERE id = ANY($1::uuid[])', [hIds]);
  }
  await query('DELETE FROM guests WHERE email LIKE $1', [`%${RUN_TAG}%`]);
  await query('DELETE FROM payment_webhook_events WHERE event_id LIKE $1', [`%${RUN_TAG}%`]);
  const uIds = [attAId, attBId].filter(Boolean);
  if (uIds.length > 0) await query('DELETE FROM users WHERE id = ANY($1::uuid[])', [uIds]);
  if (attRoleId) await query('DELETE FROM roles WHERE id = $1', [attRoleId]);
  await query('DELETE FROM audit_logs WHERE meta::text LIKE $1', [`%${RUN_TAG}%`]);
  await query('DELETE FROM refresh_tokens WHERE revoked_at IS NOT NULL');
}

describe('Domains 6 & 7: Billing, Payments, and Housekeeping', () => {
  beforeAll(async () => {
    const loginRes = await request(app)
      .post('/auth/login')
      .send({ email: process.env.SUPERADMIN_EMAIL, password: process.env.SUPERADMIN_PASSWORD });
    superToken = loginRes.body.accessToken;

    const hA = await request(app)
      .post('/hotels')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: `Bill Hotel A ${RUN_TAG}`, code: HOTEL_A_CODE, timezone: 'Asia/Kolkata', currency_code: 'INR' });
    hotelAId = hA.body.data.id;

    const hB = await request(app)
      .post('/hotels')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: `Bill Hotel B ${RUN_TAG}`, code: HOTEL_B_CODE, timezone: 'Asia/Kolkata', currency_code: 'INR' });
    hotelBId = hB.body.data.id;

    // Seed charge codes for Hotel A via creating & listing
    const rRole = await request(app)
      .post('/roles')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: `HKAtt ${RUN_TAG}`, permissions: ['housekeeping.read', 'hk_task.update_own'] });
    attRoleId = rRole.body.data.id;

    const uA = await request(app)
      .post('/users')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ email: `atta_${RUN_TAG}@example.com`, password: 'TestPassword123!', name: 'Att A' });
    attAId = uA.body.data.id;
    const uB = await request(app)
      .post('/users')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ email: `attb_${RUN_TAG}@example.com`, password: 'TestPassword123!', name: 'Att B' });
    attBId = uB.body.data.id;

    for (const uid of [attAId, attBId]) {
      await request(app)
        .put(`/users/${uid}/roles`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ assignments: [{ roleId: attRoleId, hotelId: hotelAId }] });
    }

    attAToken = (await request(app).post('/auth/login').send({ email: `atta_${RUN_TAG}@example.com`, password: 'TestPassword123!' })).body.accessToken;
    attBToken = (await request(app).post('/auth/login').send({ email: `attb_${RUN_TAG}@example.com`, password: 'TestPassword123!' })).body.accessToken;

    const rt = await request(app).post(`/hotels/${hotelAId}/room-types`).set('Authorization', `Bearer ${superToken}`).send({ code: 'DLX', name: 'Deluxe' });
    rtAId = rt.body.data.id;
    room1Id = (await request(app).post(`/hotels/${hotelAId}/rooms`).set('Authorization', `Bearer ${superToken}`).send({ room_type_id: rtAId, room_number: '101' })).body.data.id;
    room2Id = (await request(app).post(`/hotels/${hotelAId}/rooms`).set('Authorization', `Bearer ${superToken}`).send({ room_type_id: rtAId, room_number: '102' })).body.data.id;

    planId = (await request(app).post(`/hotels/${hotelAId}/rate-plans`).set('Authorization', `Bearer ${superToken}`).send({ code: 'BAR', name: 'BAR' })).body.data.id;
    await request(app).put(`/hotels/${hotelAId}/rate-plans/${planId}/room-types`).set('Authorization', `Bearer ${superToken}`).send({ roomTypeIds: [rtAId] });
    await request(app).post(`/hotels/${hotelAId}/inventory/generate`).set('Authorization', `Bearer ${superToken}`).send({ from: TODAY, to: D2 });
    const s = await request(app).post(`/hotels/${hotelAId}/seasons`).set('Authorization', `Bearer ${superToken}`).send({ name: 'Std', start_date: TODAY, end_date: D2 });
    await request(app).put(`/hotels/${hotelAId}/seasons/${s.body.data.id}/rates`).set('Authorization', `Bearer ${superToken}`).send({
      rates: [{ rate_plan_id: planId, room_type_id: rtAId, base_rate: 4000 }],
    });
    await request(app).post(`/hotels/${hotelAId}/daily-rates/generate`).set('Authorization', `Bearer ${superToken}`).send({ from: TODAY, to: D2 });

    // Tax rule: 5% exclusive on food
    await request(app).post(`/hotels/${hotelAId}/tax-rules`).set('Authorization', `Bearer ${superToken}`).send({
      name: 'GST5', rate_percent: 5, applies_to: 'food', is_inclusive: false, valid_from: TODAY,
    });

    // Enable zero-balance check-out requirement
    await request(app).put(`/hotels/${hotelAId}/settings`).set('Authorization', `Bearer ${superToken}`).send({
      require_zero_balance_check_out: true,
    });

    // Walk-in booking & check-in on room 101
    const wi = await request(app).post(`/hotels/${hotelAId}/stays/walk-in`).set('Authorization', `Bearer ${superToken}`).send({
      room_type_id: rtAId, rate_plan_id: planId, room_id: room1Id, check_out: D2, adults: 2,
      contact_name: 'Bill Guest', contact_email: `bill_${RUN_TAG}@example.com`,
    });
    expect(wi.status).toBe(201);
    stayId = wi.body.data.stay.id;

    // Trigger stay.checked_in consumer -> opens guest folio + seeds charge codes
    await handleStayCheckedInEvent({
      hotel_id: hotelAId,
      payload: { stay_id: stayId, reservation_id: wi.body.data.reservation.id },
    });

    const folios = await request(app).get(`/hotels/${hotelAId}/folios?stayId=${stayId}`).set('Authorization', `Bearer ${superToken}`);
    expect(folios.body.data.length).toBe(1);
    folio1Id = folios.body.data[0].id;

    const ccList = await request(app).get(`/hotels/${hotelAId}/charge-codes`).set('Authorization', `Bearer ${superToken}`);
    foodCodeId = ccList.body.data.find((c) => c.code === 'FOOD').id;
  }, 30_000);

  afterAll(async () => {
    await cleanup();
    await pool.end();
  }, 30_000);

  it('handles concurrent folio postings, tax lines, void, transfer and reconciliation', async () => {
    // 10 parallel FOOD charges of 100 (+5% exclusive tax = 105 each => 1050 total)
    const posts = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        request(app)
          .post(`/hotels/${hotelAId}/folios/${folio1Id}/charges`)
          .set('Authorization', `Bearer ${superToken}`)
          .send({ charge_code_id: foodCodeId, description: `Snack ${i}`, quantity: 1, unit_amount: 100 })
      )
    );
    expect(posts.every((r) => r.status === 201)).toBe(true);

    const folioRead = await request(app).get(`/hotels/${hotelAId}/folios/${folio1Id}`).set('Authorization', `Bearer ${superToken}`);
    expect(Number(folioRead.body.data.balance)).toBe(1050);

    // Reconciliation must show zero mismatches!
    const recon = await reconcileFolioBalances(hotelAId);
    expect(recon.mismatches.length).toBe(0);

    // Void one entry reverses charge + its child tax (-105 => 945)
    const oneChargeId = posts[0].body.data.charge.id;
    const voidRes = await request(app)
      .post(`/hotels/${hotelAId}/folio-entries/${oneChargeId}/void`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ reason: 'Posted in error' });
    expect(voidRes.status).toBe(200);
    expect(voidRes.body.data.balance).toBe(945);

    // Transfer 145 to a second master folio
    const f2 = await request(app)
      .post(`/hotels/${hotelAId}/folios`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ folio_type: 'master' });
    folio2Id = f2.body.data.id;

    const txRes = await request(app)
      .post(`/hotels/${hotelAId}/folios/${folio1Id}/transfer`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ to_folio_id: folio2Id, amount: 145, description: 'Company split' });
    expect(txRes.status).toBe(200);
    expect(txRes.body.data.from_balance).toBe(800);
    expect(txRes.body.data.to_balance).toBe(145);
  });

  it('verifies idempotent webhooks, refund limits, gapless invoices, and check-out balance gate', async () => {
    // Check-out blocked while balance (800) > 0
    const blockedCo = await request(app)
      .post(`/hotels/${hotelAId}/stays/${stayId}/check-out`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({});
    expect(blockedCo.status).toBe(409);

    // Card payment creates pending payment with gateway_ref
    const payRes = await request(app)
      .post(`/hotels/${hotelAId}/payments`)
      .set('Authorization', `Bearer ${superToken}`)
      .set('Idempotency-Key', `pay-${RUN_TAG}`)
      .send({ folio_id: folio1Id, method: 'card', amount: 800, card_brand: 'VISA', card_last4: '4242' });
    expect(payRes.status).toBe(201);
    expect(payRes.body.data.status).toBe('pending');
    const paymentId = payRes.body.data.id;
    const gwRef = payRes.body.data.gateway_ref;

    // Invalid webhook signature -> 401
    const whPayload = { event_id: `evt_${RUN_TAG}`, event_type: 'payment.captured', gateway_ref: gwRef };
    const badSig = await request(app)
      .post('/webhooks/payments/mock')
      .set('x-webhook-signature', 'deadbeef')
      .send(whPayload);
    expect(badSig.status).toBe(401);

    // Valid webhook captures payment & updates folio balance to 0
    const raw = JSON.stringify(whPayload);
    const sig = signWebhookPayload(raw);
    const wh1 = await request(app)
      .post('/webhooks/payments/mock')
      .set('Content-Type', 'application/json')
      .set('x-webhook-signature', sig)
      .send(raw);
    expect(wh1.status).toBe(200);
    expect(wh1.body.duplicate).toBe(false);

    // Duplicate webhook is ignored
    const wh2 = await request(app)
      .post('/webhooks/payments/mock')
      .set('Content-Type', 'application/json')
      .set('x-webhook-signature', sig)
      .send(raw);
    expect(wh2.status).toBe(200);
    expect(wh2.body.duplicate).toBe(true);

    // Refund exceeding captured amount rejected with 409
    const badRefund = await request(app)
      .post(`/hotels/${hotelAId}/payments/${paymentId}/refund`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ amount: 900, reason: 'Too much' });
    expect(badRefund.status).toBe(409);

    // Gapless sequential invoices
    const inv1 = await request(app)
      .post(`/hotels/${hotelAId}/folios/${folio1Id}/invoice`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ bill_to_name: 'Bill Guest' });
    expect(inv1.status).toBe(201);
    expect(inv1.body.data.invoice_no).toMatch(/^INV\/\d{4}-\d{2}\/00001$/);

    const inv2 = await request(app)
      .post(`/hotels/${hotelAId}/folios/${folio2Id}/invoice`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ bill_to_name: 'Acme Corp' });
    expect(inv2.status).toBe(201);
    expect(inv2.body.data.invoice_no).toMatch(/^INV\/\d{4}-\d{2}\/00002$/);

    const cn = await request(app)
      .post(`/hotels/${hotelAId}/invoices/${inv1.body.data.id}/credit-note`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ reason: 'Goodwill refund' });
    expect(cn.status).toBe(201);
    expect(cn.body.data.doc_type).toBe('credit_note');
  });

  it('runs night audit once and rejects duplicate run for same business date', async () => {
    const run1 = await request(app)
      .post(`/hotels/${hotelAId}/night-audit/run`)
      .set('Authorization', `Bearer ${superToken}`);
    expect(run1.status).toBe(201);
    expect(run1.body.data.status).toBe('completed');

    // Immediately running again for the newly rolled date succeeds with a distinct date;
    // verify the unique constraint blocks repeating the already-completed business_date.
    const dupInsert = await query(
      `INSERT INTO night_audit_runs (hotel_id, business_date, status)
       VALUES ($1, $2::date, 'running')`,
      [hotelAId, run1.body.data.business_date]
    ).then(() => false).catch((e) => e.code === '23505');
    expect(dupInsert).toBe(true);
  });

  it('handles HK events idempotently, own-task enforcement, room blocks, linen, lost-found and minibar', async () => {
    // Minibar charge posts to room 101's open/new folio
    const mb = await request(app)
      .post(`/hotels/${hotelAId}/rooms/${room1Id}/minibar`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ items: [{ description: 'Water bottle', quantity: 2, unit_amount: 50 }] });
    expect(mb.status).toBe(201);

    // Duplicate stay.checked_out event creates only ONE auto checkout_clean task
    await handleCheckoutHkEvent({ hotel_id: hotelAId, payload: { room_id: room1Id } });
    await handleCheckoutHkEvent({ hotel_id: hotelAId, payload: { room_id: room1Id } });

    const tasksRes = await request(app)
      .get(`/hotels/${hotelAId}/hk-tasks?date=${TODAY}`)
      .set('Authorization', `Bearer ${superToken}`);
    const autoTasks = tasksRes.body.data.filter((t) => t.room_id === room1Id && t.task_type === 'checkout_clean');
    expect(autoTasks.length).toBe(1);
    const taskId = autoTasks[0].id;

    // Assign task to Attendant A
    await request(app)
      .post(`/hotels/${hotelAId}/hk-tasks/assign`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ task_ids: [taskId], assigned_to: attAId });

    // Attendant B cannot start Attendant A's task -> 403
    const denyB = await request(app)
      .post(`/hotels/${hotelAId}/hk-tasks/${taskId}/start`)
      .set('Authorization', `Bearer ${attBToken}`);
    expect(denyB.status).toBe(403);

    // Attendant A starts & finishes -> room becomes clean; supervisor inspects -> inspected
    expect((await request(app).post(`/hotels/${hotelAId}/hk-tasks/${taskId}/start`).set('Authorization', `Bearer ${attAToken}`)).status).toBe(200);
    expect((await request(app).post(`/hotels/${hotelAId}/hk-tasks/${taskId}/finish`).set('Authorization', `Bearer ${attAToken}`).send({})).status).toBe(200);
    const insp = await request(app)
      .post(`/hotels/${hotelAId}/hk-tasks/${taskId}/inspect`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ result: 'pass' });
    expect(insp.status).toBe(200);
    expect(insp.body.data.status).toBe('inspected');

    // Room block on room 102 increases out_of_order; overlapping block rejected with 409
    const blk1 = await request(app)
      .post(`/hotels/${hotelAId}/room-blocks`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ room_id: room2Id, from_date: D1, to_date: D2, category: 'maintenance', reason: 'Plumbing' });
    expect(blk1.status).toBe(201);

    const blkDup = await request(app)
      .post(`/hotels/${hotelAId}/room-blocks`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ room_id: room2Id, from_date: D2, to_date: D2, category: 'deep_clean', reason: 'Overlap' });
    expect(blkDup.status).toBe(409);

    const rel = await request(app)
      .post(`/hotels/${hotelAId}/room-blocks/${blk1.body.data.id}/release`)
      .set('Authorization', `Bearer ${superToken}`);
    expect(rel.status).toBe(200);

    // Linen floor check
    const li = await request(app)
      .post(`/hotels/${hotelAId}/linen-items`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: `Bath Towel ${RUN_TAG}`, par_level: 10 });
    expect(li.status).toBe(201);
    const mvFail = await request(app)
      .post(`/hotels/${hotelAId}/linen-movements`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ linen_item_id: li.body.data.id, from_state: 'clean', to_state: 'in_use', quantity: 5 });
    expect(mvFail.status).toBe(409);
    await request(app)
      .post(`/hotels/${hotelAId}/linen-movements`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ linen_item_id: li.body.data.id, to_state: 'clean', quantity: 5 });
    const stock = await request(app).get(`/hotels/${hotelAId}/linen-stock`).set('Authorization', `Bearer ${superToken}`);
    expect(stock.body.data[0].low_stock).toBe(true);

    // Lost & found requires claimed_by_name on claim
    const lf = await request(app)
      .post(`/hotels/${hotelAId}/lost-found`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ description: 'Silver watch', found_date: TODAY, room_id: room1Id });
    expect(lf.status).toBe(201);
    const badClaim = await request(app)
      .patch(`/hotels/${hotelAId}/lost-found/${lf.body.data.id}`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ status: 'claimed' });
    expect(badClaim.status).toBe(400);
    const okClaim = await request(app)
      .patch(`/hotels/${hotelAId}/lost-found/${lf.body.data.id}`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ status: 'claimed', claimed_by_name: 'Bill Guest' });
    expect(okClaim.status).toBe(200);
    expect(okClaim.body.data.claim_verified_by).toBeTruthy();

    // Board works for Hotel A attendant, denied on Hotel B
    expect((await request(app).get(`/hotels/${hotelAId}/housekeeping/board`).set('Authorization', `Bearer ${attAToken}`)).status).toBe(200);
    expect((await request(app).get(`/hotels/${hotelBId}/housekeeping/board`).set('Authorization', `Bearer ${attAToken}`)).status).toBe(403);
  });
});
