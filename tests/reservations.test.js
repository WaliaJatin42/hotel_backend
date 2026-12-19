import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../src/app.js';
import { pool, query } from '../src/database/db.js';
import { addDays, getHotelLocalDate } from '../src/common/dates.js';
import { evaluateCancellationPenalty } from '../src/modules/cancellation-policies/cancellation-policies.service.js';
import { releaseExpiredGroupBlocks } from '../src/modules/group-bookings/group-bookings.service.js';
import { matchWaitlistEntries } from '../src/modules/waitlist/waitlist.service.js';

const RUN_TAG = `r${Date.now().toString().slice(-6)}`;
const HOTEL_A_CODE = `C${RUN_TAG}`.slice(0, 10).toUpperCase();
const HOTEL_B_CODE = `D${RUN_TAG}`.slice(0, 10).toUpperCase();

const TODAY = getHotelLocalDate('Asia/Kolkata');
const D1 = addDays(TODAY, 10);
const D2 = addDays(TODAY, 11);
const D3 = addDays(TODAY, 12);
const D5 = addDays(TODAY, 14);
const D6 = addDays(TODAY, 15);
const D7 = addDays(TODAY, 16);

let superToken;
let managerToken;
let hotelAId;
let hotelBId;
let managerRoleId;
let managerUserId;
let rtAId;
let roomA1Id;
let roomA2Id;
let policyId;
let barPlanId;
let memberPlanId;
let seasonId;
let promoId;
let pkgId;

async function cleanup() {
  if (hotelAId || hotelBId) {
    const ids = [hotelAId, hotelBId].filter(Boolean);
    await query('DELETE FROM outbox_events WHERE hotel_id = ANY($1::uuid[])', [ids]);
    await query('DELETE FROM waitlist_entries WHERE hotel_id = ANY($1::uuid[])', [ids]);
    await query('DELETE FROM inventory_holds WHERE hotel_id = ANY($1::uuid[])', [ids]);
    await query('DELETE FROM reservations WHERE hotel_id = ANY($1::uuid[])', [ids]);
    await query('DELETE FROM group_bookings WHERE hotel_id = ANY($1::uuid[])', [ids]);
    await query('DELETE FROM hotels WHERE id = ANY($1::uuid[])', [ids]);
  }
  if (managerUserId) {
    await query('DELETE FROM guests WHERE created_by = $1', [managerUserId]);
    await query('DELETE FROM users WHERE id = $1', [managerUserId]);
  }
  await query("DELETE FROM guests WHERE email LIKE 'race%@example.com'");
  if (managerRoleId) {
    await query('DELETE FROM roles WHERE id = $1', [managerRoleId]);
  }
  await query('DELETE FROM audit_logs WHERE meta::text LIKE $1', [`%${RUN_TAG}%`]);
  await query('DELETE FROM refresh_tokens WHERE revoked_at IS NOT NULL');
}

describe('Domains 2 & 3: Inventory, Rates, and Reservations', () => {
  beforeAll(async () => {
    const loginRes = await request(app)
      .post('/auth/login')
      .send({
        email: process.env.SUPERADMIN_EMAIL,
        password: process.env.SUPERADMIN_PASSWORD,
      });
    expect(loginRes.status).toBe(200);
    superToken = loginRes.body.accessToken;

    const hA = await request(app)
      .post('/hotels')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: `Res Hotel A ${RUN_TAG}`, code: HOTEL_A_CODE, timezone: 'Asia/Kolkata', currency_code: 'INR' });
    expect(hA.status).toBe(201);
    hotelAId = hA.body.data.id;

    const hB = await request(app)
      .post('/hotels')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: `Res Hotel B ${RUN_TAG}`, code: HOTEL_B_CODE, timezone: 'America/New_York', currency_code: 'USD' });
    expect(hB.status).toBe(201);
    hotelBId = hB.body.data.id;

    const roleRes = await request(app)
      .post('/roles')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: `ResMgr ${RUN_TAG}`, permissions: ['reservation.read', 'reservation.create', 'reservation.edit', 'reservation.cancel'] });
    expect(roleRes.status).toBe(201);
    managerRoleId = roleRes.body.data.id;

    const uEmail = `resmgr_${RUN_TAG}@example.com`;
    const userRes = await request(app)
      .post('/users')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ email: uEmail, password: 'TestPassword123!', name: `ResMgr ${RUN_TAG}` });
    expect(userRes.status).toBe(201);
    managerUserId = userRes.body.data.id;

    await request(app)
      .put(`/users/${managerUserId}/roles`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ assignments: [{ roleId: managerRoleId, hotelId: hotelAId }] });

    const mLogin = await request(app)
      .post('/auth/login')
      .send({ email: uEmail, password: 'TestPassword123!' });
    expect(mLogin.status).toBe(200);
    managerToken = mLogin.body.accessToken;

    const rtRes = await request(app)
      .post(`/hotels/${hotelAId}/room-types`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ code: 'STD', name: 'Standard', base_occupancy: 2, max_adults: 3, max_children: 2, max_occupancy: 4 });
    expect(rtRes.status).toBe(201);
    rtAId = rtRes.body.data.id;

    const r1 = await request(app)
      .post(`/hotels/${hotelAId}/rooms`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ room_type_id: rtAId, room_number: '101' });
    roomA1Id = r1.body.data.id;
    const r2 = await request(app)
      .post(`/hotels/${hotelAId}/rooms`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ room_type_id: rtAId, room_number: '102' });
    roomA2Id = r2.body.data.id;

    const polRes = await request(app)
      .post(`/hotels/${hotelAId}/cancellation-policies`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        name: 'Flex 48h',
        rules: [
          { hours_before: 48, penalty: 'none' },
          { hours_before: 0, penalty: 'first_night' },
        ],
      });
    expect(polRes.status).toBe(201);
    policyId = polRes.body.data.id;

    const barRes = await request(app)
      .post(`/hotels/${hotelAId}/rate-plans`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ code: 'BAR', name: 'Best Available', cancellation_policy_id: policyId });
    expect(barRes.status).toBe(201);
    barPlanId = barRes.body.data.id;

    const memRes = await request(app)
      .post(`/hotels/${hotelAId}/rate-plans`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        code: 'MEM',
        name: 'Member -10%',
        parent_rate_plan_id: barPlanId,
        derive_type: 'percent',
        derive_value: -10,
        cancellation_policy_id: policyId,
      });
    expect(memRes.status).toBe(201);
    memberPlanId = memRes.body.data.id;

    await request(app)
      .put(`/hotels/${hotelAId}/rate-plans/${barPlanId}/room-types`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ roomTypeIds: [rtAId] });
    await request(app)
      .put(`/hotels/${hotelAId}/rate-plans/${memberPlanId}/room-types`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ roomTypeIds: [rtAId] });

    // Tax rule (12% exclusive)
    await request(app)
      .post(`/hotels/${hotelAId}/tax-rules`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: 'GST', rate_percent: 12, applies_to: 'room', is_inclusive: false, valid_from: TODAY });
  }, 30_000);

  afterAll(async () => {
    await cleanup();
    await pool.end();
  }, 30_000);

  it('rejects derived rate plan loops', async () => {
    const loopRes = await request(app)
      .patch(`/hotels/${hotelAId}/rate-plans/${barPlanId}`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ parent_rate_plan_id: memberPlanId, derive_type: 'percent', derive_value: -5 });
    expect(loopRes.status).toBe(400);
  });

  it('generates inventory idempotently and protects manual rate overrides on regeneration', async () => {
    const gen1 = await request(app)
      .post(`/hotels/${hotelAId}/inventory/generate`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ from: D1, to: D7 });
    expect(gen1.status).toBe(201);
    expect(gen1.body.data.inserted).toBe(7);

    const gen2 = await request(app)
      .post(`/hotels/${hotelAId}/inventory/generate`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ from: D1, to: D7 });
    expect(gen2.status).toBe(201);
    expect(gen2.body.data.inserted).toBe(0);

    const seasonRes = await request(app)
      .post(`/hotels/${hotelAId}/seasons`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: 'Regular', start_date: D1, end_date: D7, priority: 1 });
    expect(seasonRes.status).toBe(201);
    seasonId = seasonRes.body.data.id;

    const srRes = await request(app)
      .put(`/hotels/${hotelAId}/seasons/${seasonId}/rates`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        rates: [{ rate_plan_id: barPlanId, room_type_id: rtAId, base_rate: 4000, extra_adult_rate: 1000, extra_child_rate: 500 }],
      });
    expect(srRes.status).toBe(200);

    const drGen = await request(app)
      .post(`/hotels/${hotelAId}/daily-rates/generate`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ from: D1, to: D7 });
    expect(drGen.status).toBe(201);

    // Override D2 to 6000
    const overrideRes = await request(app)
      .patch(`/hotels/${hotelAId}/daily-rates`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ from: D2, to: D2, rate_plan_id: barPlanId, roomTypeIds: [rtAId], base_rate: 6000 });
    expect(overrideRes.status).toBe(200);

    // Regenerate — D2 MUST stay 6000!
    await request(app)
      .post(`/hotels/${hotelAId}/daily-rates/generate`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ from: D1, to: D7 });

    const drList = await request(app)
      .get(`/hotels/${hotelAId}/daily-rates?from=${D2}&to=${D2}&ratePlanId=${barPlanId}`)
      .set('Authorization', `Bearer ${superToken}`);
    expect(Number(drList.body.data[0].base_rate)).toBe(6000);
    expect(drList.body.data[0].is_override).toBe(true);
  });

  it('calculates quotes with extra occupancy, derived plans, packages, promos and taxes', async () => {
    const pkgRes = await request(app)
      .post(`/hotels/${hotelAId}/packages`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ code: 'BFST', name: 'Breakfast', price: 500, pricing_mode: 'per_person_per_night' });
    expect(pkgRes.status).toBe(201);
    pkgId = pkgRes.body.data.id;

    const promoRes = await request(app)
      .post(`/hotels/${hotelAId}/promotions`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ code: `SAVE${RUN_TAG}`.toUpperCase(), name: 'Save 10%', discount_type: 'percent', discount_value: 10, usage_limit: 1 });
    expect(promoRes.status).toBe(201);
    promoId = promoRes.body.data.id;

    const q = await request(app)
      .post(`/hotels/${hotelAId}/quote`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        room_type_id: rtAId,
        rate_plan_id: memberPlanId,
        check_in: D1,
        check_out: D2, // 1 night; BAR=4000, extra_adult=1000 -> MEM(-10%)=3600 + 900 = 4500
        adults: 3,
        children: 0,
        promo_code: `SAVE${RUN_TAG}`.toUpperCase(), // -10% on 4500 = 450 -> net 4050
        package_ids: [pkgId], // 500 * 3 * 1 = 1500
      });
    expect(q.status).toBe(200);
    expect(q.body.data.per_night[0].base_rate).toBe(3600);
    expect(q.body.data.per_night[0].extras).toBe(900);
    expect(q.body.data.discount_amount).toBe(450);
    expect(q.body.data.tax_exclusive_amount).toBe(486); // 12% of 4050
    expect(q.body.data.total_amount).toBe(6036); // 4500 + 1500 - 450 + 486
  });

  it('prevents double booking under 100 parallel requests for the last room', async () => {
    // Set out_of_order = 1 on D1 so only 1 room remains sellable on D1!
    const invSet = await request(app)
      .patch(`/hotels/${hotelAId}/inventory`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ from: D1, to: D1, roomTypeIds: [rtAId], out_of_order: 1 });
    expect(invSet.status).toBe(200);

    const attempts = Array.from({ length: 100 }, (_, i) =>
      request(app)
        .post(`/hotels/${hotelAId}/reservations`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({
          contact_name: `Race Guest ${i}`,
          contact_email: `race${i}@example.com`,
          rooms: [{ room_type_id: rtAId, rate_plan_id: barPlanId, check_in: D1, check_out: D2, adults: 2 }],
        })
    );

    const responses = await Promise.all(attempts);
    const successes = responses.filter((r) => r.status === 201);
    const conflicts = responses.filter((r) => r.status === 409);

    expect(successes.length).toBe(1);
    expect(conflicts.length).toBe(99);

    // Inventory safety rule: cannot raise out_of_order to 2 when 1 room is already sold!
    const unsafe = await request(app)
      .patch(`/hotels/${hotelAId}/inventory`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ from: D1, to: D1, roomTypeIds: [rtAId], out_of_order: 2 });
    expect(unsafe.status).toBe(409);

    // Cancel the winning booking to restore inventory for later tests
    const winnerId = successes[0].body.data.id;
    const cancelRes = await request(app)
      .post(`/hotels/${hotelAId}/reservations/${winnerId}/cancel`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ reason: 'Cleanup after race' });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.data.status).toBe('cancelled');
  }, 60_000);

  it('handles idempotent retry, version conflict, room assignment conflict, and cross-hotel denial', async () => {
    const idemKey = `idem-${RUN_TAG}`;
    const b1 = await request(app)
      .post(`/hotels/${hotelAId}/reservations`)
      .set('Authorization', `Bearer ${managerToken}`)
      .set('Idempotency-Key', idemKey)
      .send({
        contact_name: 'Alice Idem',
        contact_email: 'alice@example.com',
        rooms: [{ room_type_id: rtAId, rate_plan_id: barPlanId, check_in: D5, check_out: D6, adults: 2 }],
      });
    expect(b1.status).toBe(201);
    const res1Id = b1.body.data.id;
    const rr1Id = b1.body.data.rooms[0].id;

    // Retry with same idempotency key returns 200 and SAME id
    const b1Retry = await request(app)
      .post(`/hotels/${hotelAId}/reservations`)
      .set('Authorization', `Bearer ${managerToken}`)
      .set('Idempotency-Key', idemKey)
      .send({
        contact_name: 'Alice Idem',
        contact_email: 'alice@example.com',
        rooms: [{ room_type_id: rtAId, rate_plan_id: barPlanId, check_in: D5, check_out: D6, adults: 2 }],
      });
    expect(b1Retry.status).toBe(200);
    expect(b1Retry.body.replayed).toBe(true);
    expect(b1Retry.body.data.id).toBe(res1Id);

    // Version conflict
    const staleEdit = await request(app)
      .patch(`/hotels/${hotelAId}/reservations/${res1Id}`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ version: 99, contact_name: 'Stale' });
    expect(staleEdit.status).toBe(409);

    // Second booking overlapping D5-D6
    const b2 = await request(app)
      .post(`/hotels/${hotelAId}/reservations`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        contact_name: 'Bob Overlap',
        rooms: [{ room_type_id: rtAId, rate_plan_id: barPlanId, check_in: D5, check_out: D6, adults: 2 }],
      });
    expect(b2.status).toBe(201);
    const res2Id = b2.body.data.id;
    const rr2Id = b2.body.data.rooms[0].id;

    // Assign room 101 to booking 1 -> OK
    const assign1 = await request(app)
      .post(`/hotels/${hotelAId}/reservations/${res1Id}/assign-room`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ reservation_room_id: rr1Id, room_id: roomA1Id });
    expect(assign1.status).toBe(200);

    // Assign same physical room 101 to overlapping booking 2 -> 409 (exclusion constraint 23P01)
    const assignConflict = await request(app)
      .post(`/hotels/${hotelAId}/reservations/${res2Id}/assign-room`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ reservation_room_id: rr2Id, room_id: roomA1Id });
    expect(assignConflict.status).toBe(409);

    // Assign room 102 to booking 2 -> OK
    const assign2 = await request(app)
      .post(`/hotels/${hotelAId}/reservations/${res2Id}/assign-room`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ reservation_room_id: rr2Id, room_id: roomA2Id });
    expect(assign2.status).toBe(200);

    // Cross-hotel denial: Hotel A manager denied on Hotel B
    const denyB = await request(app)
      .get(`/hotels/${hotelBId}/reservations`)
      .set('Authorization', `Bearer ${managerToken}`);
    expect(denyB.status).toBe(403);

    // Waitlist matching after cancellation
    const wl = await request(app)
      .post(`/hotels/${hotelAId}/waitlist`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ room_type_id: rtAId, check_in: D5, check_out: D6, contact_name: 'Waiter' });
    expect(wl.status).toBe(201);

    await request(app)
      .post(`/hotels/${hotelAId}/reservations/${res1Id}/cancel`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ reason: 'Changed plans' });

    const matched = await matchWaitlistEntries(hotelAId);
    expect(matched.notifiedCount).toBe(1);
  });

  it('evaluates cancellation penalties accurately across timezones and releases expired group blocks', async () => {
    const rules = [
      { hours_before: 48, penalty: 'none' },
      { hours_before: 0, penalty: 'first_night' },
    ];
    // 2026-12-25 14:00 IST = 2026-12-25 08:30 UTC
    const early = evaluateCancellationPenalty(rules, {
      checkInDate: '2026-12-25',
      checkInTime: '14:00:00',
      timezone: 'Asia/Kolkata',
      now: new Date('2026-12-23T08:00:00Z'), // 48.5h before
      firstNightAmount: 4000,
      totalAmount: 8000,
    });
    expect(early.fee).toBe(0);

    // 2026-12-25 14:00 EST (UTC-5) = 2026-12-25 19:00 UTC -> 2026-12-23T19:30Z is 47.5h before -> penalty!
    const lateNy = evaluateCancellationPenalty(rules, {
      checkInDate: '2026-12-25',
      checkInTime: '14:00:00',
      timezone: 'America/New_York',
      now: new Date('2026-12-23T19:30:00Z'),
      firstNightAmount: 4000,
      totalAmount: 8000,
    });
    expect(lateNy.fee).toBe(4000);

    // Group booking block & cut-off release job
    const grp = await request(app)
      .post(`/hotels/${hotelAId}/group-bookings`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        name: `Conf ${RUN_TAG}`,
        arrival_date: D6,
        departure_date: D7,
        cutoff_date: addDays(TODAY, -1), // already past cutoff
      });
    expect(grp.status).toBe(201);
    const groupId = grp.body.data.id;

    const blk = await request(app)
      .put(`/hotels/${hotelAId}/group-bookings/${groupId}/blocks`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ blocks: [{ room_type_id: rtAId, stay_date: D6, rooms_blocked: 1 }] });
    expect(blk.status).toBe(200);

    const released = await releaseExpiredGroupBlocks(hotelAId);
    expect(released.releasedGroups).toBe(1);
    expect(released.releasedRooms).toBe(1);
  });
});
