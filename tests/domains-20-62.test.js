import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import crypto from 'node:crypto';
import app from '../src/app.js';
import { pool, query } from '../src/database/db.js';

const TAG = `d${Date.now().toString().slice(-6)}`;
const HOTEL_CODE = `D${TAG}`.slice(0, 10).toUpperCase();

let superToken;
let hotelId;
let glCashId;
let glRevId;
let fiscalPeriodId;
let legalEntityId;
let ownerId;
let shiftId;
let svId;
let roomTypeId;
let tenantId;
let apiClientId;
let sopId;
let downtimeId;

async function cleanup() {
  if (hotelId) {
    await query('DELETE FROM parking_assignments WHERE slot_id IN (SELECT id FROM parking_slots WHERE hotel_id = $1)', [hotelId]);
    await query('DELETE FROM parking_slots WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM laundry_orders WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM laundry_item_types WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM case_events WHERE case_id IN (SELECT id FROM cases WHERE hotel_id = $1)', [hotelId]);
    await query('DELETE FROM cases WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM temperature_logs WHERE point_id IN (SELECT id FROM temperature_points WHERE hotel_id = $1)', [hotelId]);
    await query('DELETE FROM temperature_points WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM audits WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM device_events WHERE device_id IN (SELECT id FROM iot_devices WHERE hotel_id = $1)', [hotelId]);
    await query('DELETE FROM iot_devices WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM meter_readings WHERE meter_id IN (SELECT id FROM meters WHERE hotel_id = $1)', [hotelId]);
    await query('DELETE FROM meters WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM incidents WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM late_entries WHERE downtime_id IN (SELECT id FROM downtime_events WHERE hotel_id = $1)', [hotelId]);
    await query('DELETE FROM downtime_events WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM settlement_batches WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM payment_terminals WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM stored_value_ledger WHERE account_id IN (SELECT id FROM stored_value_accounts WHERE hotel_id = $1)', [hotelId]);
    await query('DELETE FROM stored_value_accounts WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM cashier_shifts WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM hotel_owners WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM leads WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM competitors WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM journal_entries WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM document_counters WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM search_documents WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM files WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM access_reviews WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM room_types WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM hotels WHERE id = $1', [hotelId]);
  }
  if (fiscalPeriodId) await query('DELETE FROM fiscal_periods WHERE id = $1', [fiscalPeriodId]);
  if (glCashId || glRevId) {
    await query('DELETE FROM gl_accounts WHERE id = ANY($1::uuid[])', [[glCashId, glRevId].filter(Boolean)]);
  }
  if (legalEntityId) await query('DELETE FROM legal_entities WHERE id = $1', [legalEntityId]);
  if (ownerId) await query('DELETE FROM owners WHERE id = $1', [ownerId]);
  if (tenantId) await query('DELETE FROM tenants WHERE id = $1', [tenantId]);
  if (apiClientId) await query('DELETE FROM api_clients WHERE id = $1', [apiClientId]);
  if (sopId) await query('DELETE FROM sop_documents WHERE id = $1', [sopId]);
  await query('DELETE FROM checklist_templates WHERE name LIKE $1', [`%${TAG}%`]);
  await query('DELETE FROM subprocessors WHERE name LIKE $1', [`%${TAG}%`]);
  await query('DELETE FROM processed_client_actions WHERE result::text LIKE $1', [`%${TAG}%`]);
  await query('DELETE FROM ai_audit_log WHERE feature LIKE $1', [`%${TAG}%`]);
  await query('DELETE FROM refresh_tokens WHERE revoked_at IS NOT NULL');
}

describe('Domains 20–62 integration verification', () => {
  beforeAll(async () => {
    const login = await request(app)
      .post('/auth/login')
      .send({ email: process.env.SUPERADMIN_EMAIL, password: process.env.SUPERADMIN_PASSWORD });
    expect(login.status).toBe(200);
    superToken = login.body.accessToken;

    const h = await request(app)
      .post('/hotels')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: `D20 Hotel ${TAG}`, code: HOTEL_CODE, timezone: 'Asia/Kolkata', currency_code: 'INR' });
    expect(h.status).toBe(201);
    hotelId = h.body.data.id;

    const rt = await request(app)
      .post(`/hotels/${hotelId}/room-types`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ code: `RT${TAG.slice(-3)}`, name: 'Standard', base_occupancy: 2, max_adults: 2, max_children: 0, max_occupancy: 2 });
    expect(rt.status).toBe(201);
    roomTypeId = rt.body.data.id;
  }, 20_000);

  afterAll(async () => {
    await cleanup();
    await pool.end();
  }, 20_000);

  it('Part 1 (Domains 20–25): journals, fiscal lock, legal entity, owner share, cashier shift, stored value', async () => {
    const le = await request(app).post('/legal-entities').set('Authorization', `Bearer ${superToken}`)
      .send({ name: `Entity ${TAG}`, countryCode: 'IN', baseCurrency: 'INR' });
    expect(le.status).toBe(201);
    legalEntityId = le.body.data.id;

    const link = await request(app).put(`/hotels/${hotelId}/legal-entity`).set('Authorization', `Bearer ${superToken}`)
      .send({ legalEntityId });
    expect(link.status).toBe(200);

    const a1 = await request(app).post('/finance/gl-accounts').set('Authorization', `Bearer ${superToken}`)
      .send({ code: `1000-${TAG}`, name: 'Cash', accountType: 'asset' });
    const a2 = await request(app).post('/finance/gl-accounts').set('Authorization', `Bearer ${superToken}`)
      .send({ code: `4000-${TAG}`, name: 'Room Revenue', accountType: 'revenue' });
    expect(a1.status).toBe(201);
    expect(a2.status).toBe(201);
    glCashId = a1.body.data.id;
    glRevId = a2.body.data.id;

    const badJe = await request(app).post('/finance/journal-entries').set('Authorization', `Bearer ${superToken}`)
      .send({
        hotelId,
        entryDate: '2026-12-20',
        lines: [
          { accountId: glCashId, debit: 100, credit: 0 },
          { accountId: glRevId, debit: 0, credit: 90 },
        ],
      });
    expect(badJe.status).toBe(400);

    const je = await request(app).post('/finance/journal-entries').set('Authorization', `Bearer ${superToken}`)
      .send({
        hotelId,
        entryDate: '2026-12-20',
        description: `Sale ${TAG}`,
        lines: [
          { accountId: glCashId, debit: 500, credit: 0 },
          { accountId: glRevId, debit: 0, credit: 500 },
        ],
      });
    expect(je.status).toBe(201);
    expect(je.body.data.total_debit).toBe('500.00');

    const rev = await request(app).post(`/finance/journal-entries/${je.body.data.id}/reverse`).set('Authorization', `Bearer ${superToken}`)
      .send({ entryDate: '2026-12-20' });
    expect(rev.status).toBe(201);

    const fp = await request(app).post('/finance/fiscal-periods').set('Authorization', `Bearer ${superToken}`)
      .send({ legalEntityId, periodStart: '2025-01-01', periodEnd: '2025-01-31' });
    expect(fp.status).toBe(201);
    fiscalPeriodId = fp.body.data.id;
    await request(app).post(`/finance/fiscal-periods/${fiscalPeriodId}/close`).set('Authorization', `Bearer ${superToken}`);
    const lockedJe = await request(app).post('/finance/journal-entries').set('Authorization', `Bearer ${superToken}`)
      .send({
        hotelId,
        entryDate: '2025-01-15',
        lines: [
          { accountId: glCashId, debit: 10, credit: 0 },
          { accountId: glRevId, debit: 0, credit: 10 },
        ],
      });
    expect(lockedJe.status).toBe(409);

    const own = await request(app).post('/owners').set('Authorization', `Bearer ${superToken}`)
      .send({ name: `Owner ${TAG}` });
    expect(own.status).toBe(201);
    ownerId = own.body.data.id;
    expect((await request(app).put(`/hotels/${hotelId}/owners`).set('Authorization', `Bearer ${superToken}`).send({ ownerId, sharePercent: 60 })).status).toBe(200);

    const sh = await request(app).post(`/hotels/${hotelId}/cashier-shifts/open`).set('Authorization', `Bearer ${superToken}`)
      .send({ station: 'FD-1', openingFloat: 1000 });
    expect(sh.status).toBe(201);
    shiftId = sh.body.data.id;
    const dupSh = await request(app).post(`/hotels/${hotelId}/cashier-shifts/open`).set('Authorization', `Bearer ${superToken}`)
      .send({ station: 'FD-2', openingFloat: 500 });
    expect(dupSh.status).toBe(409);
    const cls = await request(app).post(`/hotels/${hotelId}/cashier-shifts/${shiftId}/close`).set('Authorization', `Bearer ${superToken}`)
      .send({ countedCash: 1000 });
    expect(cls.status).toBe(200);
    expect(cls.body.data.status).toBe('closed');

    const sv = await request(app).post(`/hotels/${hotelId}/stored-value`).set('Authorization', `Bearer ${superToken}`)
      .send({ kind: 'gift_card', currencyCode: 'INR', amount: 250 });
    expect(sv.status).toBe(201);
    expect(sv.body.data.code).toBeTruthy();
    expect(sv.body.data.code_hash).toBeUndefined();
    svId = sv.body.data.id;
    expect((await request(app).post(`/hotels/${hotelId}/stored-value/${svId}/redeem`).set('Authorization', `Bearer ${superToken}`).send({ amount: 100 })).status).toBe(200);
    expect((await request(app).post(`/hotels/${hotelId}/stored-value/${svId}/redeem`).set('Authorization', `Bearer ${superToken}`).send({ amount: 200 })).status).toBe(409);
  });

  it('Parts 2–3 (Domains 26–38): commercial, segments whitelist, cases, parking overlap', async () => {
    const comp = await request(app).post(`/hotels/${hotelId}/competitors`).set('Authorization', `Bearer ${superToken}`)
      .send({ name: `Comp ${TAG}`, starRating: 4 });
    expect(comp.status).toBe(201);

    const lead = await request(app).post(`/hotels/${hotelId}/leads`).set('Authorization', `Bearer ${superToken}`)
      .send({ contactName: `Lead ${TAG}`, expectedValue: 50000 });
    expect(lead.status).toBe(201);

    const badSeg = await request(app).post(`/hotels/${hotelId}/segments`).set('Authorization', `Bearer ${superToken}`)
      .send({ name: 'Bad', rules: { sql_injection_field: 'x' } });
    expect(badSeg.status).toBe(400);

    const cs = await request(app).post(`/hotels/${hotelId}/cases`).set('Authorization', `Bearer ${superToken}`)
      .send({ source: 'front_desk', category: 'noise', severity: 'high', description: `Case ${TAG}` });
    expect(cs.status).toBe(201);
    expect(cs.body.data.case_no).toMatch(/^CS-\d{4}-\d{4}$/);

    const slot = await request(app).post(`/hotels/${hotelId}/parking-slots`).set('Authorization', `Bearer ${superToken}`)
      .send({ slotNo: `P-${TAG}` });
    expect(slot.status).toBe(201);
    const pa1 = await request(app).post(`/hotels/${hotelId}/parking-assignments`).set('Authorization', `Bearer ${superToken}`)
      .send({ slotId: slot.body.data.id, plateNo: 'DL01AB1234', startsAt: '2026-12-20T10:00:00Z', endsAt: '2026-12-20T14:00:00Z' });
    expect(pa1.status).toBe(201);
    const pa2 = await request(app).post(`/hotels/${hotelId}/parking-assignments`).set('Authorization', `Bearer ${superToken}`)
      .send({ slotId: slot.body.data.id, plateNo: 'DL01CD5678', startsAt: '2026-12-20T12:00:00Z', endsAt: '2026-12-20T16:00:00Z' });
    expect(pa2.status).toBe(409);
  });

  it('Parts 4–6 (Domains 39–62): HACCP, IoT partition, SOP, downtime, sync, search, API client, access review', async () => {
    const pt = await request(app).post(`/hotels/${hotelId}/temperature-points`).set('Authorization', `Bearer ${superToken}`)
      .send({ name: 'Walk-in Fridge', pointType: 'fridge', minC: 1, maxC: 5 });
    expect(pt.status).toBe(201);
    const log = await request(app).post(`/hotels/${hotelId}/temperature-points/${pt.body.data.id}/logs`).set('Authorization', `Bearer ${superToken}`)
      .send({ readingC: 8.5, correctiveAction: 'Door closed' });
    expect(log.status).toBe(201);
    expect(log.body.data.in_range).toBe(false);

    const dev = await request(app).post(`/hotels/${hotelId}/iot-devices`).set('Authorization', `Bearer ${superToken}`)
      .send({ deviceType: 'thermostat', externalId: `dev-${TAG}` });
    expect(dev.status).toBe(201);
    const ev = await request(app).post(`/hotels/${hotelId}/iot-devices/${dev.body.data.id}/events`).set('Authorization', `Bearer ${superToken}`)
      .send({ eventType: 'temp_change', value: { c: 22 } });
    expect(ev.status).toBe(201);

    const sop = await request(app).post('/workplace/sops').set('Authorization', `Bearer ${superToken}`)
      .send({ title: `Check-in SOP ${TAG}` });
    expect(sop.status).toBe(201);
    sopId = sop.body.data.id;
    const sopV = await request(app).post(`/workplace/sops/${sopId}/versions`).set('Authorization', `Bearer ${superToken}`)
      .send({ body: 'Step 1: Greet guest warmly.' });
    expect(sopV.status).toBe(201);
    expect(sopV.body.data.version).toBe(1);

    const dt = await request(app).post(`/hotels/${hotelId}/downtime-events`).set('Authorization', `Bearer ${superToken}`)
      .send({ scope: 'internet', startedAt: '2026-12-20T05:00:00Z' });
    expect(dt.status).toBe(201);
    downtimeId = dt.body.data.id;
    const le = await request(app).post(`/hotels/${hotelId}/downtime-events/${downtimeId}/late-entries`).set('Authorization', `Bearer ${superToken}`)
      .send({ entryType: 'payment', occurredAt: '2026-12-20T05:15:00Z', payload: { amount: 100 } });
    expect(le.status).toBe(201);
    expect((await request(app).post(`/hotels/${hotelId}/downtime-events/${downtimeId}/reconcile`).set('Authorization', `Bearer ${superToken}`)).status).toBe(200);

    const sb = await request(app).get('/workplace/sandbox/status').set('Authorization', `Bearer ${superToken}`);
    expect(sb.status).toBe(200);

    const ten = await request(app).post('/platform/tenants').set('Authorization', `Bearer ${superToken}`)
      .send({ name: `Tenant ${TAG}`, slug: `tenant-${TAG}` });
    expect(ten.status).toBe(201);
    tenantId = ten.body.data.id;

    const actionId = crypto.randomUUID();
    const act1 = await request(app).post('/platform/sync/actions').set('Authorization', `Bearer ${superToken}`)
      .send({ clientActionId: actionId, result: { tag: TAG } });
    expect(act1.body.data.deduplicated).toBe(false);
    const act2 = await request(app).post('/platform/sync/actions').set('Authorization', `Bearer ${superToken}`)
      .send({ clientActionId: actionId, result: { tag: TAG } });
    expect(act2.body.data.deduplicated).toBe(true);

    expect((await request(app).put('/platform/search/documents').set('Authorization', `Bearer ${superToken}`).send({
      entityType: 'hotel',
      entityId: hotelId,
      hotelId,
      title: `Grand ${TAG}`,
      requiredPermission: 'hotel.read',
    })).status).toBe(200);
    const sr = await request(app).get(`/platform/search?q=${TAG}`).set('Authorization', `Bearer ${superToken}`);
    expect(sr.status).toBe(200);
    expect(sr.body.data.length).toBeGreaterThanOrEqual(1);

    const ac = await request(app).post('/platform/api-clients').set('Authorization', `Bearer ${superToken}`)
      .send({ name: `Partner ${TAG}`, scopes: ['availability:read'] });
    expect(ac.status).toBe(201);
    expect(ac.body.data.client_secret).toBeTruthy();
    expect(ac.body.data.secret_hash).toBeUndefined();
    apiClientId = ac.body.data.id;

    const ai = await request(app).post('/platform/ai-audit-logs').set('Authorization', `Bearer ${superToken}`)
      .send({ feature: `review_summary_${TAG}`, hotelId, model: 'test-model' });
    expect(ai.status).toBe(201);

    const ar = await request(app).post('/platform/access-reviews').set('Authorization', `Bearer ${superToken}`)
      .send({ period: `2026-Q4-${TAG}`, hotelId });
    expect(ar.status).toBe(201);
    expect(ar.body.data.itemCount).toBeGreaterThanOrEqual(1);

    expect(roomTypeId).toBeTruthy();
  });
});
