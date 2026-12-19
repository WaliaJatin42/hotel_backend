import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../src/app.js';
import { pool, query } from '../src/database/db.js';
import { addDays, getHotelLocalDate } from '../src/common/dates.js';
import { decryptSecret, encryptSecret } from '../src/common/crypto.js';
import { normalizeEmail, normalizePhoneE164 } from '../src/common/normalize.js';
import { processPendingOutboxEvents } from '../src/common/outbox.js';

const RUN_TAG = `f${Date.now().toString().slice(-6)}`;
const HOTEL_A_CODE = `G${RUN_TAG}`.slice(0, 10).toUpperCase();
const HOTEL_B_CODE = `H${RUN_TAG}`.slice(0, 10).toUpperCase();

const TODAY = getHotelLocalDate('Asia/Kolkata');
const D1 = addDays(TODAY, 1);
const D2 = addDays(TODAY, 2);
const D3 = addDays(TODAY, 3);

let superToken;
let staffToken;
let hotelAId;
let hotelBId;
let staffRoleId;
let staffUserId;
let rtAId;
let room1Id;
let room2Id;
let room3Id;
let planId;
let guestAId;
let guestBId;
let guestDupId;
let docId;

async function cleanup() {
  if (hotelAId || hotelBId) {
    const ids = [hotelAId, hotelBId].filter(Boolean);
    await query('DELETE FROM outbox_events WHERE hotel_id = ANY($1::uuid[])', [ids]);
    await query('DELETE FROM handover_notes WHERE hotel_id = ANY($1::uuid[])', [ids]);
    await query('DELETE FROM guest_requests WHERE hotel_id = ANY($1::uuid[])', [ids]);
    await query('DELETE FROM guest_feedback WHERE hotel_id = ANY($1::uuid[])', [ids]);
    await query('DELETE FROM key_cards WHERE hotel_id = ANY($1::uuid[])', [ids]);
    await query('DELETE FROM room_moves WHERE hotel_id = ANY($1::uuid[])', [ids]);
    await query('DELETE FROM stays WHERE hotel_id = ANY($1::uuid[])', [ids]);
    await query('DELETE FROM reservations WHERE hotel_id = ANY($1::uuid[])', [ids]);
    await query('DELETE FROM loyalty_transactions WHERE hotel_id = ANY($1::uuid[])', [ids]);
  }
  const gIds = [guestAId, guestBId, guestDupId].filter(Boolean);
  if (gIds.length > 0) {
    await query('DELETE FROM loyalty_transactions WHERE guest_id = ANY($1::uuid[])', [gIds]);
    await query('DELETE FROM guests WHERE id = ANY($1::uuid[])', [gIds]);
  }
  await query('DELETE FROM guests WHERE email LIKE $1', [`%${RUN_TAG}%`]);
  if (hotelAId || hotelBId) {
    const ids = [hotelAId, hotelBId].filter(Boolean);
    await query('DELETE FROM hotels WHERE id = ANY($1::uuid[])', [ids]);
  }
  if (staffUserId) await query('DELETE FROM users WHERE id = $1', [staffUserId]);
  if (staffRoleId) await query('DELETE FROM roles WHERE id = $1', [staffRoleId]);
  await query('DELETE FROM audit_logs WHERE meta::text LIKE $1', [`%${RUN_TAG}%`]);
  await query('DELETE FROM refresh_tokens WHERE revoked_at IS NOT NULL');
}

describe('Domains 4 & 5: Guest CRM and Front Desk', () => {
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
      .send({ name: `FD Hotel A ${RUN_TAG}`, code: HOTEL_A_CODE, timezone: 'Asia/Kolkata', currency_code: 'INR' });
    hotelAId = hA.body.data.id;

    const hB = await request(app)
      .post('/hotels')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: `FD Hotel B ${RUN_TAG}`, code: HOTEL_B_CODE, timezone: 'Asia/Kolkata', currency_code: 'INR' });
    hotelBId = hB.body.data.id;

    const roleRes = await request(app)
      .post('/roles')
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        name: `FDStaff ${RUN_TAG}`,
        permissions: ['guest.read', 'guest.edit', 'front_desk.*', 'stay.*', 'key_card.*', 'guest_request.*'],
      });
    staffRoleId = roleRes.body.data.id;

    const uEmail = `fdstaff_${RUN_TAG}@example.com`;
    const uRes = await request(app)
      .post('/users')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ email: uEmail, password: 'TestPassword123!', name: `FD Staff ${RUN_TAG}` });
    staffUserId = uRes.body.data.id;

    await request(app)
      .put(`/users/${staffUserId}/roles`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ assignments: [{ roleId: staffRoleId, hotelId: hotelAId }] });

    const sLogin = await request(app)
      .post('/auth/login')
      .send({ email: uEmail, password: 'TestPassword123!' });
    staffToken = sLogin.body.accessToken;

    const rtRes = await request(app)
      .post(`/hotels/${hotelAId}/room-types`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ code: 'DLX', name: 'Deluxe', base_occupancy: 2, max_adults: 2, max_children: 1, max_occupancy: 3 });
    rtAId = rtRes.body.data.id;

    const r1 = await request(app).post(`/hotels/${hotelAId}/rooms`).set('Authorization', `Bearer ${superToken}`).send({ room_type_id: rtAId, room_number: '201' });
    room1Id = r1.body.data.id;
    const r2 = await request(app).post(`/hotels/${hotelAId}/rooms`).set('Authorization', `Bearer ${superToken}`).send({ room_type_id: rtAId, room_number: '202' });
    room2Id = r2.body.data.id;
    const r3 = await request(app).post(`/hotels/${hotelAId}/rooms`).set('Authorization', `Bearer ${superToken}`).send({ room_type_id: rtAId, room_number: '203' });
    room3Id = r3.body.data.id;

    const rpRes = await request(app).post(`/hotels/${hotelAId}/rate-plans`).set('Authorization', `Bearer ${superToken}`).send({ code: 'BAR', name: 'BAR' });
    planId = rpRes.body.data.id;
    await request(app).put(`/hotels/${hotelAId}/rate-plans/${planId}/room-types`).set('Authorization', `Bearer ${superToken}`).send({ roomTypeIds: [rtAId] });

    await request(app).post(`/hotels/${hotelAId}/inventory/generate`).set('Authorization', `Bearer ${superToken}`).send({ from: TODAY, to: D3 });
    const season = await request(app).post(`/hotels/${hotelAId}/seasons`).set('Authorization', `Bearer ${superToken}`).send({ name: 'Std', start_date: TODAY, end_date: D3 });
    await request(app).put(`/hotels/${hotelAId}/seasons/${season.body.data.id}/rates`).set('Authorization', `Bearer ${superToken}`).send({
      rates: [{ rate_plan_id: planId, room_type_id: rtAId, base_rate: 5000 }],
    });
    await request(app).post(`/hotels/${hotelAId}/daily-rates/generate`).set('Authorization', `Bearer ${superToken}`).send({ from: TODAY, to: D3 });
  }, 30_000);

  afterAll(async () => {
    await cleanup();
    await pool.end();
  }, 30_000);

  it('encrypts/decrypts secrets with tamper detection and normalizes email/phone', () => {
    const encrypted = encryptSecret('P12345678');
    expect(decryptSecret(encrypted)).toBe('P12345678');

    const tampered = Buffer.from(encrypted);
    tampered[tampered.length - 1] ^= 0xff;
    expect(() => decryptSecret(tampered)).toThrow();

    expect(normalizeEmail('  User@Example.COM ')).toBe('user@example.com');
    expect(normalizePhoneE164('09876543210', 'IN')).toBe('+919876543210');
  });

  it('enforces guest visibility, duplicate detection, encrypted docs and reveal audit', async () => {
    const gA = await request(app)
      .post('/guests')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ first_name: 'Aarav', last_name: 'Sharma', email: `aarav_${RUN_TAG}@example.com`, phone: '9876543210', hotel_id: hotelAId });
    expect(gA.status).toBe(201);
    guestAId = gA.body.data.id;

    const gB = await request(app)
      .post('/guests')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ first_name: 'Hidden', last_name: 'Guest', email: `hidden_${RUN_TAG}@example.com`, hotel_id: hotelBId });
    expect(gB.status).toBe(201);
    guestBId = gB.body.data.id;

    // Duplicate candidate detection on fuzzy name / email
    const gDup = await request(app)
      .post('/guests')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ first_name: 'Aarav', last_name: 'Sharmaa', email: `aarav2_${RUN_TAG}@example.com`, hotel_id: hotelAId });
    expect(gDup.status).toBe(201);
    guestDupId = gDup.body.data.id;
    expect(gDup.body.duplicate_candidates.some((c) => c.id === guestAId)).toBe(true);

    // Hotel A staff can read guestA, DENIED on guestB!
    const okA = await request(app).get(`/guests/${guestAId}`).set('Authorization', `Bearer ${staffToken}`);
    expect(okA.status).toBe(200);
    const denyB = await request(app).get(`/guests/${guestBId}`).set('Authorization', `Bearer ${staffToken}`);
    expect(denyB.status).toBe(403);

    // Store encrypted ID doc — list hides number, reveal decrypts
    const docRes = await request(app)
      .post(`/guests/${guestAId}/documents`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ doc_type: 'passport', number: 'Z9876543', issuing_country: 'IN', expiry_date: '2030-01-01' });
    expect(docRes.status).toBe(201);
    expect(docRes.body.data.number_last4).toBe('6543');
    expect(docRes.body.data.number_encrypted).toBeUndefined();
    expect(docRes.body.data.number).toBeUndefined();
    docId = docRes.body.data.id;

    const reveal = await request(app)
      .get(`/guests/${guestAId}/documents/${docId}/reveal`)
      .set('Authorization', `Bearer ${superToken}`);
    expect(reveal.status).toBe(200);
    expect(reveal.body.data.number).toBe('Z9876543');
  });

  it('prevents loyalty balance overspending under parallel redemptions', async () => {
    const adj = await request(app)
      .post(`/guests/${guestAId}/loyalty/adjust`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ points: 100, reason: 'Initial test credit' });
    expect(adj.status).toBe(200);
    expect(adj.body.data.points_balance).toBe(100);

    const [r1, r2] = await Promise.all([
      request(app).post(`/guests/${guestAId}/loyalty/redeem`).set('Authorization', `Bearer ${superToken}`).send({ points: 80 }),
      request(app).post(`/guests/${guestAId}/loyalty/redeem`).set('Authorization', `Bearer ${superToken}`).send({ points: 80 }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([200, 409]);
  });

  it('blocks two simultaneous check-ins into the same room and supports idempotent double check-in', async () => {
    const b1 = await request(app)
      .post(`/hotels/${hotelAId}/reservations`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        guest_id: guestAId,
        contact_name: 'Guest One',
        rooms: [{ room_type_id: rtAId, rate_plan_id: planId, check_in: TODAY, check_out: D2, adults: 2 }],
      });
    const rr1 = b1.body.data.rooms[0].id;

    const b2 = await request(app)
      .post(`/hotels/${hotelAId}/reservations`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        contact_name: 'Guest Two',
        contact_email: `g2_${RUN_TAG}@example.com`,
        rooms: [{ room_type_id: rtAId, rate_plan_id: planId, check_in: TODAY, check_out: D2, adults: 2 }],
      });
    const rr2 = b2.body.data.rooms[0].id;

    // Two different reservations racing into room 201
    const [ci1, ci2] = await Promise.all([
      request(app).post(`/hotels/${hotelAId}/stays/check-in`).set('Authorization', `Bearer ${staffToken}`).send({ reservation_room_id: rr1, room_id: room1Id, issue_keys: 2 }),
      request(app).post(`/hotels/${hotelAId}/stays/check-in`).set('Authorization', `Bearer ${staffToken}`).send({ reservation_room_id: rr2, room_id: room1Id, issue_keys: 1 }),
    ]);

    expect([ci1.status, ci2.status].sort()).toEqual([201, 409]);
    const winner = ci1.status === 201 ? { stayId: ci1.body.data.id, rrId: rr1 } : { stayId: ci2.body.data.id, rrId: rr2 };

    // Repeat check-in of winner is idempotent (200, same stay ID)
    const repeat = await request(app)
      .post(`/hotels/${hotelAId}/stays/check-in`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ reservation_room_id: winner.rrId, room_id: room1Id });
    expect(repeat.status).toBe(200);
    expect(repeat.body.idempotent).toBe(true);
    expect(repeat.body.data.id).toBe(winner.stayId);

    // Move room 201 -> 202 (revokes old keys, issues new key, sets old room dirty)
    const moveRes = await request(app)
      .post(`/hotels/${hotelAId}/stays/${winner.stayId}/move-room`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ to_room_id: room2Id, reason: 'Noise complaint', move_type: 'same_type', issue_keys: 1 });
    expect(moveRes.status).toBe(200);

    const keysAfterMove = await request(app)
      .get(`/hotels/${hotelAId}/stays/${winner.stayId}/keys`)
      .set('Authorization', `Bearer ${staffToken}`);
    const activeKeys = keysAfterMove.body.data.filter((k) => k.status === 'active');
    const revokedKeys = keysAfterMove.body.data.filter((k) => k.status === 'revoked');
    expect(activeKeys.length).toBe(1);
    expect(revokedKeys.length).toBeGreaterThanOrEqual(1);

    // Shorten stay (D2 -> D1) flags early departure and releases night D1
    const shorten = await request(app)
      .post(`/hotels/${hotelAId}/stays/${winner.stayId}/shorten`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ new_check_out: D1, reason: 'Leaving early' });
    expect(shorten.status).toBe(200);
    expect(shorten.body.data.is_early_departure).toBe(true);

    // Check-out revokes keys, sets room dirty, writes outbox event
    const coRes = await request(app)
      .post(`/hotels/${hotelAId}/stays/${winner.stayId}/check-out`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({});
    expect(coRes.status).toBe(200);
    expect(coRes.body.data.status).toBe('checked_out');

    // Room rack loads cleanly; Hotel A staff denied on Hotel B front desk
    const rack = await request(app).get(`/hotels/${hotelAId}/front-desk/room-rack`).set('Authorization', `Bearer ${staffToken}`);
    expect(rack.status).toBe(200);
    const denyB = await request(app).get(`/hotels/${hotelBId}/front-desk/room-rack`).set('Authorization', `Bearer ${staffToken}`);
    expect(denyB.status).toBe(403);

    // Outbox processes pending events cleanly
    const outboxRes = await processPendingOutboxEvents(50);
    expect(outboxRes.processed).toBeGreaterThanOrEqual(1);
  });

  it('merges duplicate guest profiles, supports anonymization, walk-ins, requests and handovers', async () => {
    const mergeRes = await request(app)
      .post(`/guests/${guestAId}/merge`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ duplicate_ids: [guestDupId] });
    expect(mergeRes.status).toBe(200);

    // Fetching merged ID resolves to surviving profile
    const lookupMerged = await request(app)
      .get(`/guests/${guestDupId}`)
      .set('Authorization', `Bearer ${superToken}`);
    expect(lookupMerged.status).toBe(200);
    expect(lookupMerged.body.data.id).toBe(guestAId);

    // Walk-in creates & checks in room 203
    const wi = await request(app)
      .post(`/hotels/${hotelAId}/stays/walk-in`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        room_type_id: rtAId,
        rate_plan_id: planId,
        room_id: room3Id,
        check_out: D1,
        adults: 1,
        contact_name: 'Walk In Guest',
        contact_email: `walkin_${RUN_TAG}@example.com`,
      });
    expect(wi.status).toBe(201);
    expect(wi.body.data.stay.status).toBe('in_house');

    // Guest request & handover note
    const reqRes = await request(app)
      .post(`/hotels/${hotelAId}/guest-requests`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ room_id: room3Id, category: 'housekeeping', description: 'Extra pillows', priority: 'normal' });
    expect(reqRes.status).toBe(201);

    const hn = await request(app)
      .post(`/hotels/${hotelAId}/handover-notes`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ note: `VIP arriving tomorrow ${RUN_TAG}`, priority: 'important' });
    expect(hn.status).toBe(201);

    const ack = await request(app)
      .post(`/hotels/${hotelAId}/handover-notes/${hn.body.data.id}/acknowledge`)
      .set('Authorization', `Bearer ${staffToken}`);
    expect(ack.status).toBe(200);
    expect(ack.body.data.acknowledged_by).toBe(staffUserId);

    // Complaint feedback queues outbox event
    const fb = await request(app)
      .post(`/hotels/${hotelAId}/feedback`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ guest_id: guestAId, overall_rating: 2, comment: 'Noisy corridor', is_complaint: true });
    expect(fb.status).toBe(201);

    // Anonymize guestB removes PII and deletes docs
    const anon = await request(app)
      .delete(`/guests/${guestBId}?anonymize=true&confirm=true`)
      .set('Authorization', `Bearer ${superToken}`);
    expect(anon.status).toBe(200);
    expect(anon.body.data.anonymized).toBe(true);
  });
});
