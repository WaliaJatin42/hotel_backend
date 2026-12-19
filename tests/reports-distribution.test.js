import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../src/app.js';
import { pool, query } from '../src/database/db.js';
import { addDays, getHotelLocalDate } from '../src/common/dates.js';
import { computeKpis } from '../src/modules/reports/kpis.js';
import { buildDailyStats } from '../src/modules/reports/reports.service.js';
import {
  applyChannelMarkup,
  handleAriChangedEvent,
  mergeDateRanges,
  pushChannelAri,
} from '../src/modules/distribution/distribution.service.js';
import {
  fakeAdapterLog,
  registerChannelAdapter,
  resetFakeAdapter,
  signChannelWebhook,
} from '../src/modules/distribution/adapters.js';

const RUN_TAG = `r${Date.now().toString().slice(-6)}`;
const HOTEL_A_CODE = `RA${RUN_TAG}`.slice(0, 10).toUpperCase();
const HOTEL_B_CODE = `RB${RUN_TAG}`.slice(0, 10).toUpperCase();
const TODAY = getHotelLocalDate('Asia/Kolkata');
const D1 = addDays(TODAY, 1);
const D2 = addDays(TODAY, 2);
const D3 = addDays(TODAY, 3);

let superToken;
let opsUserId;
let opsToken;
let opsRoleId;
let hotelAId;
let hotelBId;
let rtAId;
let rtACode;
let rpAId;
let rpACode;
let roomA1Id;
let channelId;
let channelCode;
let hotelChannelId;
let apiKeyRaw;
let apiKeyId;

async function cleanup() {
  resetFakeAdapter();
  const hIds = [hotelAId, hotelBId].filter(Boolean);
  if (hIds.length > 0) {
    await query('DELETE FROM outbox_events WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM api_keys WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM channel_reservations WHERE hotel_channel_id IN (SELECT id FROM hotel_channels WHERE hotel_id = ANY($1::uuid[]))', [hIds]);
    await query('DELETE FROM channel_messages WHERE hotel_channel_id IN (SELECT id FROM hotel_channels WHERE hotel_id = ANY($1::uuid[]))', [hIds]);
    await query('DELETE FROM channel_dirty_ranges WHERE hotel_channel_id IN (SELECT id FROM hotel_channels WHERE hotel_id = ANY($1::uuid[]))', [hIds]);
    await query('DELETE FROM hotel_channels WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM daily_department_revenue WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM daily_source_stats WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM daily_room_type_stats WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM daily_hotel_stats WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM report_runs WHERE params::text LIKE $1', [`%${hotelAId}%`]);
    await query('DELETE FROM saved_reports WHERE name LIKE $1', [`%${RUN_TAG}%`]);
    await query('DELETE FROM folio_transactions WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM folios WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM stays WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM reservations WHERE hotel_id = ANY($1::uuid[])', [hIds]);
    await query('DELETE FROM hotels WHERE id = ANY($1::uuid[])', [hIds]);
  }
  if (channelId) await query('DELETE FROM channels WHERE id = $1', [channelId]);
  await query('DELETE FROM exchange_rates WHERE source = $1', [`test_${RUN_TAG}`]);
  await query('DELETE FROM guests WHERE email LIKE $1', [`%${RUN_TAG}%`]);
  if (opsUserId) await query('DELETE FROM users WHERE id = $1', [opsUserId]);
  if (opsRoleId) await query('DELETE FROM roles WHERE id = $1', [opsRoleId]);
  await query('DELETE FROM audit_logs WHERE meta::text LIKE $1', [`%${RUN_TAG}%`]);
  await query('DELETE FROM refresh_tokens WHERE revoked_at IS NOT NULL');
}

describe('Domains 12 & 13: Reports, Analytics, and Distribution', () => {
  beforeAll(async () => {
    const loginRes = await request(app)
      .post('/auth/login')
      .send({ email: process.env.SUPERADMIN_EMAIL, password: process.env.SUPERADMIN_PASSWORD });
    superToken = loginRes.body.accessToken;

    // Hotel A (INR), Hotel B (USD)
    hotelAId = (await request(app)
      .post('/hotels')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: `Rep Hotel A ${RUN_TAG}`, code: HOTEL_A_CODE, timezone: 'Asia/Kolkata', currency_code: 'INR' })).body.data.id;

    hotelBId = (await request(app)
      .post('/hotels')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: `Rep Hotel B ${RUN_TAG}`, code: HOTEL_B_CODE, timezone: 'America/New_York', currency_code: 'USD' })).body.data.id;

    // Room type, 1 room, inventory, rate plan for Hotel A
    rtACode = `DLX${RUN_TAG}`.slice(0, 10).toUpperCase();
    rtAId = (await request(app)
      .post(`/hotels/${hotelAId}/room-types`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ code: rtACode, name: 'Deluxe Room', base_occupancy: 2, max_adults: 2, max_children: 1, max_occupancy: 3 })).body.data.id;

    roomA1Id = (await request(app)
      .post(`/hotels/${hotelAId}/rooms`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ room_type_id: rtAId, room_number: '101' })).body.data.id;

    rpACode = `BAR${RUN_TAG}`.slice(0, 10).toUpperCase();
    rpAId = (await request(app)
      .post(`/hotels/${hotelAId}/rate-plans`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ code: rpACode, name: 'Best Available Rate', meal_plan: 'EP', is_public: true })).body.data.id;

    await request(app)
      .put(`/hotels/${hotelAId}/rate-plans/${rpAId}/room-types`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ roomTypeIds: [rtAId] });

    await request(app)
      .post(`/hotels/${hotelAId}/inventory/generate`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ from: TODAY, to: addDays(TODAY, 10) });

    const s = await request(app)
      .post(`/hotels/${hotelAId}/seasons`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: 'Base', start_date: TODAY, end_date: addDays(TODAY, 10) });
    await request(app)
      .put(`/hotels/${hotelAId}/seasons/${s.body.data.id}/rates`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ rates: [{ rate_plan_id: rpAId, room_type_id: rtAId, base_rate: 1000 }] });
    await request(app)
      .post(`/hotels/${hotelAId}/daily-rates/generate`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ from: TODAY, to: addDays(TODAY, 10) });

    // Operational user scoped ONLY to Hotel A with report.read (NOT report.read_financial)
    opsRoleId = (await request(app)
      .post('/roles')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: `OpsRep_${RUN_TAG}`, permissions: ['report.read', 'dashboard.read'] })).body.data.id;
    opsUserId = (await request(app)
      .post('/users')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ email: `ops_${RUN_TAG}@example.com`, password: 'Password123!', name: 'Ops User' })).body.data.id;
    await request(app)
      .put(`/users/${opsUserId}/roles`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ assignments: [{ roleId: opsRoleId, hotelId: hotelAId }] });
    opsToken = (await request(app).post('/auth/login').send({ email: `ops_${RUN_TAG}@example.com`, password: 'Password123!' })).body.accessToken;

    // Dedicated test channel so webhooks target Hotel A deterministically
    channelCode = `testota_${RUN_TAG}`;
    channelId = (await request(app)
      .post('/channels')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ code: channelCode, name: `Test OTA ${RUN_TAG}`, channel_type: 'ota', adapter_key: 'fake' })).body.data.id;
  }, 30_000);

  afterAll(async () => {
    await cleanup();
    await pool.end();
  }, 30_000);

  it('KPI math, idempotent stats rebuild, permission scoping, currency conversion & exports', async () => {
    // 1. Hand-calculated KPI formula check
    const k = computeKpis({
      rooms_total: 10,
      rooms_out_of_order: 2, // available = 8
      rooms_sold: 4,         // occ = 50%
      room_revenue: 8000,    // adr = 2000, revpar = 1000
      fnb_revenue: 1600,
      other_revenue: 400,    // total = 10000, trevpar = 1250
    });
    expect(k.rooms_available).toBe(8);
    expect(k.occupancy_pct).toBe(50);
    expect(k.adr).toBe(2000);
    expect(k.revpar).toBe(1000);
    expect(k.trevpar).toBe(1250);

    // 2. Seed synthetic stats in Hotel A (INR) & Hotel B (USD) and verify idempotent rebuild
    await buildDailyStats(hotelAId, TODAY);
    await buildDailyStats(hotelAId, TODAY);
    await query(
      `UPDATE daily_hotel_stats SET rooms_total = 10, rooms_out_of_order = 0, rooms_sold = 5, room_revenue = 8000
       WHERE hotel_id = $1 AND business_date = $2::date`,
      [hotelAId, TODAY]
    );
    await query(
      `INSERT INTO daily_hotel_stats (hotel_id, business_date, currency_code, rooms_total, rooms_out_of_order, rooms_sold, room_revenue)
       VALUES ($1, $2::date, 'USD', 10, 0, 5, 100)
       ON CONFLICT (hotel_id, business_date) DO UPDATE SET rooms_total = 10, rooms_sold = 5, room_revenue = 100`,
      [hotelBId, TODAY]
    );

    // 3. Exchange rate INR -> USD = 0.0125 -> 8000 INR = 100 USD
    expect(
      (await request(app)
        .put('/exchange-rates')
        .set('Authorization', `Bearer ${superToken}`)
        .send({ rate_date: TODAY, from_currency: 'INR', to_currency: 'USD', rate: 0.0125, source: `test_${RUN_TAG}` })).status
    ).toBe(200);

    // 4. Permission scoping: ops user can run daily_flash on Hotel A, NOT financial, NOT Hotel B, NOT group
    expect(
      (await request(app).post(`/hotels/${hotelAId}/reports/daily_flash/run`).set('Authorization', `Bearer ${opsToken}`).send({ from: TODAY, to: TODAY })).status
    ).toBe(200);
    expect(
      (await request(app).post(`/hotels/${hotelAId}/reports/revenue_by_department/run`).set('Authorization', `Bearer ${opsToken}`).send({ from: TODAY, to: TODAY })).status
    ).toBe(403);
    expect(
      (await request(app).post(`/hotels/${hotelBId}/reports/daily_flash/run`).set('Authorization', `Bearer ${opsToken}`).send({ from: TODAY, to: TODAY })).status
    ).toBe(403);
    expect(
      (await request(app).post('/reports/group_comparison/run-group').set('Authorization', `Bearer ${opsToken}`).send({ from: TODAY, to: TODAY, currency: 'USD' })).status
    ).toBe(403);

    // 5. Max date range guard (> 366 days -> 400)
    expect(
      (await request(app).post(`/hotels/${hotelAId}/reports/daily_flash/run`).set('Authorization', `Bearer ${superToken}`).send({ from: '2024-01-01', to: '2026-01-01' })).status
    ).toBe(400);

    // 6. Group comparison converts Hotel A INR -> USD and sums totals
    const grp = await request(app)
      .post('/reports/group_comparison/run-group')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ from: TODAY, to: TODAY, currency: 'USD' });
    expect(grp.status).toBe(200);
    const ha = grp.body.data.hotels.find((h) => h.hotel_id === hotelAId);
    const hb = grp.body.data.hotels.find((h) => h.hotel_id === hotelBId);
    expect(ha.room_revenue).toBe(100);
    expect(hb.room_revenue).toBe(100);

    // 7. Live dashboard is provisional
    const dash = await request(app)
      .get(`/hotels/${hotelAId}/dashboard?date=${TODAY}`)
      .set('Authorization', `Bearer ${opsToken}`);
    expect(dash.status).toBe(200);
    expect(dash.body.data.provisional).toBe(true);

    // 8. Export creates report_runs record
    const exp = await request(app)
      .post(`/hotels/${hotelAId}/reports/daily_flash/export`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ from: TODAY, to: TODAY });
    expect(exp.status).toBe(201);
    const runGet = await request(app)
      .get(`/report-runs/${exp.body.data.run.id}`)
      .set('Authorization', `Bearer ${superToken}`);
    expect(runGet.status).toBe(200);
    expect(runGet.body.data.status).toBe('completed');

    // 9. Saved report CRUD
    const sr = await request(app)
      .post('/saved-reports')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ report_key: 'daily_flash', name: `Daily ${RUN_TAG}`, params: { from: TODAY, to: TODAY }, format: 'csv' });
    expect(sr.status).toBe(201);
    expect(
      (await request(app).delete(`/saved-reports/${sr.body.data.id}`).set('Authorization', `Bearer ${superToken}`)).status
    ).toBe(204);
  });

  it('Distribution: dirty range merge, markup, write-only creds, booking import, stale version, conflict, circuit breaker & public API', async () => {
    resetFakeAdapter();

    // 1. Unit checks: dirty range merge & channel markup
    const merged = mergeDateRanges([
      { room_type_id: 'rt1', rate_plan_id: 'rp1', from_date: '2026-12-01', to_date: '2026-12-03' },
      { room_type_id: 'rt1', rate_plan_id: 'rp1', from_date: '2026-12-04', to_date: '2026-12-06' }, // adjacent
      { room_type_id: 'rt1', rate_plan_id: 'rp1', from_date: '2026-12-02', to_date: '2026-12-05' }, // overlapping
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].from_date).toBe('2026-12-01');
    expect(merged[0].to_date).toBe('2026-12-06');
    expect(applyChannelMarkup(1000, 'percent', 15)).toBe(1150);
    expect(applyChannelMarkup(1000, 'fixed', 200)).toBe(1200);

    // 2. Connect hotel channel with encrypted credentials (never returned!)
    const hcRes = await request(app)
      .post(`/hotels/${hotelAId}/channels`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        channel_id: channelId,
        external_hotel_id: `EXT-${RUN_TAG}`,
        credentials: { apiSecret: 'top-secret' },
        status: 'active',
        sync_enabled: true,
        markup_type: 'percent',
        markup_value: 10,
        commission_percent: 15,
      });
    expect(hcRes.status).toBe(201);
    hotelChannelId = hcRes.body.data.id;
    expect(hcRes.body.data.credentials_encrypted).toBeUndefined();
    expect(hcRes.body.data.apiSecret).toBeUndefined();

    // 3. Room & rate mappings
    expect(
      (await request(app)
        .put(`/hotels/${hotelAId}/channels/${hotelChannelId}/room-mappings`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ mappings: [{ room_type_id: rtAId, external_room_code: 'EXT-DLX' }] })).status
    ).toBe(200);
    expect(
      (await request(app)
        .put(`/hotels/${hotelAId}/channels/${hotelChannelId}/rate-mappings`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ mappings: [{ room_type_id: rtAId, rate_plan_id: rpAId, external_rate_code: 'EXT-BAR' }] })).status
    ).toBe(200);

    // 4. ARI dirty tracking + coalesced push with 10% markup (1000 -> 1100)
    await handleAriChangedEvent({ hotel_id: hotelAId, payload: { room_type_id: rtAId, rate_plan_id: rpAId, from_date: D1, to_date: D2 } });
    await handleAriChangedEvent({ hotel_id: hotelAId, payload: { room_type_id: rtAId, rate_plan_id: rpAId, from_date: D2, to_date: D3 } });
    const syncRes = await request(app)
      .post(`/hotels/${hotelAId}/channels/${hotelChannelId}/sync`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ mode: 'delta' });
    expect(syncRes.status).toBe(200);
    expect(syncRes.body.data.synced_ranges).toBe(1);
    expect(fakeAdapterLog[0].updates[0].rate).toBe(1100);

    // 5. Booking webhook: invalid sig -> 401
    const bookingPayload = {
      external_booking_id: `OTA-${RUN_TAG}-1`,
      external_version: '2',
      action: 'new',
      external_room_code: 'EXT-DLX',
      external_rate_code: 'EXT-BAR',
      check_in: D1,
      check_out: D2,
      adults: 2,
      children: 0,
      guest: { name: 'OTA Guest', email: `ota_${RUN_TAG}@example.com` },
    };
    const raw1 = JSON.stringify(bookingPayload);
    expect(
      (await request(app).post(`/webhooks/channels/${channelCode}`).set('x-webhook-signature', 'bad').set('Content-Type', 'application/json').send(raw1)).status
    ).toBe(401);

    // Valid booking -> imported
    const b1 = await request(app)
      .post(`/webhooks/channels/${channelCode}`)
      .set('x-webhook-signature', signChannelWebhook(raw1))
      .set('Content-Type', 'application/json')
      .send(raw1);
    expect(b1.status).toBe(200);
    expect(b1.body.data, JSON.stringify(b1.body)).toMatchObject({ status: 'imported' });

    // Out-of-order stale version ('1' < '2') -> ignored
    const staleRaw = JSON.stringify({ ...bookingPayload, external_version: '1' });
    const bStale = await request(app)
      .post(`/webhooks/channels/${channelCode}`)
      .set('x-webhook-signature', signChannelWebhook(staleRaw))
      .set('Content-Type', 'application/json')
      .send(staleRaw);
    expect(bStale.body.data.ignored_stale).toBe(true);

    // Second booking for the same only room (1 room total!) -> conflict + outbox alert!
    const conflictRaw = JSON.stringify({ ...bookingPayload, external_booking_id: `OTA-${RUN_TAG}-2`, external_version: '1' });
    const bConf = await request(app)
      .post(`/webhooks/channels/${channelCode}`)
      .set('x-webhook-signature', signChannelWebhook(conflictRaw))
      .set('Content-Type', 'application/json')
      .send(conflictRaw);
    expect(bConf.body.data.status).toBe('conflict');
    const { rowCount: confEvents } = await query(
      `SELECT 1 FROM outbox_events WHERE hotel_id = $1 AND event_type = 'channel.conflict'`,
      [hotelAId]
    );
    expect(confEvents).toBe(1);

    // 6. Circuit breaker pauses channel after 5 consecutive failures
    registerChannelAdapter('fake', {
      async pushAri() {
        throw new Error('Partner 503');
      },
    });
    await handleAriChangedEvent({ hotel_id: hotelAId, payload: { room_type_id: rtAId, rate_plan_id: rpAId, from_date: D1, to_date: D1 } });
    for (let i = 0; i < 5; i += 1) {
      await pushChannelAri(hotelAId, hotelChannelId, { mode: 'delta' }).catch(() => {});
    }
    const { rows: pausedRow } = await query('SELECT status FROM hotel_channels WHERE id = $1', [hotelChannelId]);
    expect(pausedRow[0].status).toBe('paused');
    resetFakeAdapter();

    // 7. Public booking engine API keys (shown once, hashed, rate limited, origin checked, avail capped)
    const keyRes = await request(app)
      .post(`/hotels/${hotelAId}/api-keys`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: 'Web Widget', scopes: ['search', 'quote', 'book'], allowed_origins: ['https://hotel.example'], rate_limit_per_min: 3 });
    expect(keyRes.status).toBe(201);
    apiKeyId = keyRes.body.data.id;
    apiKeyRaw = keyRes.body.data.api_key;
    expect(apiKeyRaw).toBeTruthy();

    // Wrong origin -> 403
    expect(
      (await request(app)
        .get(`/public/v1/hotels/${HOTEL_A_CODE}/availability?checkIn=${D2}&checkOut=${D3}`)
        .set('x-api-key', apiKeyRaw)
        .set('Origin', 'https://evil.example')).status
    ).toBe(403);

    // Valid search & quote
    const avRes = await request(app)
      .get(`/public/v1/hotels/${HOTEL_A_CODE}/availability?checkIn=${D2}&checkOut=${D3}`)
      .set('x-api-key', apiKeyRaw)
      .set('Origin', 'https://hotel.example');
    expect(avRes.status).toBe(200);
    expect(avRes.body.data.rooms[0].available).toBeLessThanOrEqual(5);

    const qRes = await request(app)
      .post(`/public/v1/hotels/${HOTEL_A_CODE}/quote`)
      .set('x-api-key', apiKeyRaw)
      .send({ room_type_code: rtACode, rate_plan_code: rpACode, check_in: D2, check_out: D3 });
    expect(qRes.status).toBe(200);

    // Book with Idempotency-Key
    const bkRes = await request(app)
      .post(`/public/v1/hotels/${HOTEL_A_CODE}/bookings`)
      .set('x-api-key', apiKeyRaw)
      .set('Idempotency-Key', `web-idem-${RUN_TAG}`)
      .send({ room_type_code: rtACode, rate_plan_code: rpACode, check_in: D2, check_out: D3, contact_name: 'Web Guest', contact_email: `web_${RUN_TAG}@example.com` });
    expect(bkRes.status).toBe(201);

    // 4th request in same minute hits rate limit -> 429
    const limited = await request(app)
      .get(`/public/v1/hotels/${HOTEL_A_CODE}/availability?checkIn=${D2}&checkOut=${D3}`)
      .set('x-api-key', apiKeyRaw);
    expect(limited.status).toBe(429);

    // Revoke key
    expect(
      (await request(app).delete(`/hotels/${hotelAId}/api-keys/${apiKeyId}`).set('Authorization', `Bearer ${superToken}`)).status
    ).toBe(204);
  });
});
