import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../src/app.js';
import { pool, query } from '../src/database/db.js';
import { cache } from '../src/common/cache.js';
import { getEffectiveTaxRules } from '../src/modules/tax-rules/tax-rules.service.js';

const RUN_TAG = `t${Date.now().toString().slice(-6)}`;
const HOTEL_A_CODE = `A${RUN_TAG}`.slice(0, 10).toUpperCase();
const HOTEL_B_CODE = `B${RUN_TAG}`.slice(0, 10).toUpperCase();

let superToken;
let managerToken;
let hotelAId;
let hotelBId;
let managerRoleId;
let managerUserId;
let hotelAmenityId;
let roomAmenityId;
let buildingAId;
let floorAId;
let floorBId;
let roomTypeAId;
let roomTypeBId;
let taxRuleId;
let imageId;

async function cleanup() {
  if (managerUserId) {
    await query('DELETE FROM users WHERE id = $1', [managerUserId]);
  }
  if (managerRoleId) {
    await query('DELETE FROM roles WHERE id = $1', [managerRoleId]);
  }
  if (hotelAId || hotelBId) {
    const ids = [hotelAId, hotelBId].filter(Boolean);
    await query('DELETE FROM hotels WHERE id = ANY($1::uuid[])', [ids]);
  }
  if (hotelAmenityId || roomAmenityId) {
    const ids = [hotelAmenityId, roomAmenityId].filter(Boolean);
    await query('DELETE FROM amenities WHERE id = ANY($1::uuid[])', [ids]);
  }
  await query('DELETE FROM audit_logs WHERE meta::text LIKE $1', [`%${RUN_TAG}%`]);
  await query('DELETE FROM refresh_tokens WHERE revoked_at IS NOT NULL');
}

describe('Domain 1: Group and Property Management', () => {
  beforeAll(async () => {
    const loginRes = await request(app)
      .post('/auth/login')
      .send({
        email: process.env.SUPERADMIN_EMAIL,
        password: process.env.SUPERADMIN_PASSWORD,
      });

    expect(loginRes.status).toBe(200);
    superToken = loginRes.body.accessToken;

    const createHotelA = await request(app)
      .post('/hotels')
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        name: `Hotel Alpha ${RUN_TAG}`,
        code: HOTEL_A_CODE,
        city: 'Mumbai',
        country_code: 'IN',
        timezone: 'Asia/Kolkata',
        currency_code: 'INR',
      });
    expect(createHotelA.status).toBe(201);
    hotelAId = createHotelA.body.data.id;

    const createHotelB = await request(app)
      .post('/hotels')
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        name: `Hotel Beta ${RUN_TAG}`,
        code: HOTEL_B_CODE,
        city: 'Delhi',
        country_code: 'IN',
        timezone: 'Asia/Kolkata',
        currency_code: 'INR',
      });
    expect(createHotelB.status).toBe(201);
    hotelBId = createHotelB.body.data.id;

    const roleRes = await request(app)
      .post('/roles')
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        name: `PropMgr ${RUN_TAG}`,
        permissions: ['hotel.read', 'room.*', 'room_type.*'],
      });
    expect(roleRes.status).toBe(201);
    managerRoleId = roleRes.body.data.id;

    const userEmail = `mgr_${RUN_TAG}@example.com`;
    const userRes = await request(app)
      .post('/users')
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        email: userEmail,
        password: 'TestPassword123!',
        name: `Manager ${RUN_TAG}`,
      });
    expect(userRes.status).toBe(201);
    managerUserId = userRes.body.data.id;

    const assignRes = await request(app)
      .put(`/users/${managerUserId}/roles`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        assignments: [{ roleId: managerRoleId, hotelId: hotelAId }],
      });
    expect(assignRes.status).toBe(200);

    const mgrLogin = await request(app)
      .post('/auth/login')
      .send({ email: userEmail, password: 'TestPassword123!' });
    expect(mgrLogin.status).toBe(200);
    managerToken = mgrLogin.body.accessToken;
  });

  afterAll(async () => {
    await cleanup();
    await pool.end();
  });

  it('rejects changing hotel code and invalid timezone/currency', async () => {
    const badTz = await request(app)
      .patch(`/hotels/${hotelAId}`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ timezone: 'Not/A_Zone' });
    expect(badTz.status).toBe(400);

    const badCur = await request(app)
      .patch(`/hotels/${hotelAId}`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ currency_code: 'ZZZ' });
    expect(badCur.status).toBe(400);

    const changeCode = await request(app)
      .patch(`/hotels/${hotelAId}`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ code: 'NEWCODE' });
    expect(changeCode.status).toBe(400);
  });

  it('filters GET /hotels by access and denies Hotel A manager on Hotel B', async () => {
    const mgrHotels = await request(app)
      .get('/hotels')
      .set('Authorization', `Bearer ${managerToken}`);
    expect(mgrHotels.status).toBe(200);
    const mgrIds = mgrHotels.body.data.map((h) => h.id);
    expect(mgrIds).toContain(hotelAId);
    expect(mgrIds).not.toContain(hotelBId);

    const superHotels = await request(app)
      .get('/hotels')
      .set('Authorization', `Bearer ${superToken}`);
    expect(superHotels.status).toBe(200);
    const superIds = superHotels.body.data.map((h) => h.id);
    expect(superIds).toContain(hotelAId);
    expect(superIds).toContain(hotelBId);

    const allowA = await request(app)
      .get(`/hotels/${hotelAId}/rooms`)
      .set('Authorization', `Bearer ${managerToken}`);
    expect(allowA.status).toBe(200);

    const denyB = await request(app)
      .get(`/hotels/${hotelBId}/rooms`)
      .set('Authorization', `Bearer ${managerToken}`);
    expect(denyB.status).toBe(403);

    const denyCreate = await request(app)
      .post('/hotels')
      .set('Authorization', `Bearer ${managerToken}`)
      .set('x-hotel-id', hotelAId)
      .send({ name: 'Sneaky', code: `S${RUN_TAG}`.slice(0, 10).toUpperCase() });
    expect(denyCreate.status).toBe(403);
  });

  it('creates amenities and rejects wrong category links', async () => {
    const ha = await request(app)
      .post('/amenities')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ key: `pool_${RUN_TAG}`, name: 'Pool', category: 'hotel' });
    expect(ha.status).toBe(201);
    hotelAmenityId = ha.body.data.id;

    const ra = await request(app)
      .post('/amenities')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ key: `ac_${RUN_TAG}`, name: 'AC', category: 'room' });
    expect(ra.status).toBe(201);
    roomAmenityId = ra.body.data.id;

    const wrongCat = await request(app)
      .put(`/hotels/${hotelAId}/amenities`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ amenityIds: [roomAmenityId] });
    expect(wrongCat.status).toBe(400);

    const linkOk = await request(app)
      .put(`/hotels/${hotelAId}/amenities`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ amenityIds: [hotelAmenityId] });
    expect(linkOk.status).toBe(200);
    expect(linkOk.body.data.length).toBe(1);
  });

  it('creates buildings, floors, room types and blocks cross-hotel references', async () => {
    const bA = await request(app)
      .post(`/hotels/${hotelAId}/buildings`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: 'Tower A', code: 'TA' });
    expect(bA.status).toBe(201);
    buildingAId = bA.body.data.id;

    const fA = await request(app)
      .post(`/hotels/${hotelAId}/floors`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ building_id: buildingAId, floor_number: 3, name: 'Floor 3' });
    expect(fA.status).toBe(201);
    floorAId = fA.body.data.id;

    const fB = await request(app)
      .post(`/hotels/${hotelBId}/floors`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ floor_number: 1, name: 'B Floor 1' });
    expect(fB.status).toBe(201);
    floorBId = fB.body.data.id;

    const badFloor = await request(app)
      .post(`/hotels/${hotelBId}/floors`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ building_id: buildingAId, floor_number: 2 });
    expect(badFloor.status).toBe(400);

    const rtA = await request(app)
      .post(`/hotels/${hotelAId}/room-types`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        code: 'DLX',
        name: 'Deluxe',
        base_occupancy: 2,
        max_adults: 2,
        max_children: 1,
        max_occupancy: 3,
      });
    expect(rtA.status).toBe(201);
    roomTypeAId = rtA.body.data.id;

    const rtB = await request(app)
      .post(`/hotels/${hotelBId}/room-types`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ code: 'STD', name: 'Standard' });
    expect(rtB.status).toBe(201);
    roomTypeBId = rtB.body.data.id;

    const rtLink = await request(app)
      .put(`/hotels/${hotelAId}/room-types/${roomTypeAId}/amenities`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ amenityIds: [roomAmenityId] });
    expect(rtLink.status).toBe(200);

    const crossRoom = await request(app)
      .post(`/hotels/${hotelAId}/rooms`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ room_type_id: roomTypeBId, room_number: '101' });
    expect(crossRoom.status).toBe(400);

    const crossFloor = await request(app)
      .post(`/hotels/${hotelAId}/rooms`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ room_type_id: roomTypeAId, floor_id: floorBId, room_number: '101' });
    expect(crossFloor.status).toBe(400);
  });

  it('handles bulk room creation, duplicates, cap, and delete protections', async () => {
    const tooMany = await request(app)
      .post(`/hotels/${hotelAId}/rooms/bulk`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ room_type_id: roomTypeAId, start_number: 1, end_number: 501 });
    expect(tooMany.status).toBe(400);

    const bulkOk = await request(app)
      .post(`/hotels/${hotelAId}/rooms/bulk`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        room_type_id: roomTypeAId,
        floor_id: floorAId,
        prefix: 'A',
        start_number: 301,
        end_number: 305,
      });
    expect(bulkOk.status).toBe(201);
    expect(bulkOk.body.count).toBe(5);

    const bulkDup = await request(app)
      .post(`/hotels/${hotelAId}/rooms/bulk`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        room_type_id: roomTypeAId,
        floor_id: floorAId,
        prefix: 'A',
        start_number: 305,
        end_number: 308,
      });
    expect(bulkDup.status).toBe(409);

    const dupSingle = await request(app)
      .post(`/hotels/${hotelAId}/rooms`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ room_type_id: roomTypeAId, room_number: 'a301' });
    expect(dupSingle.status).toBe(409);

    const rtDelBlocked = await request(app)
      .delete(`/hotels/${hotelAId}/room-types/${roomTypeAId}`)
      .set('Authorization', `Bearer ${superToken}`);
    expect(rtDelBlocked.status).toBe(409);

    const hotelDelBlocked = await request(app)
      .delete(`/hotels/${hotelAId}`)
      .set('Authorization', `Bearer ${superToken}`);
    expect(hotelDelBlocked.status).toBe(409);

    const floorDelBlocked = await request(app)
      .delete(`/hotels/${hotelAId}/floors/${floorAId}`)
      .set('Authorization', `Bearer ${superToken}`);
    expect(floorDelBlocked.status).toBe(409);

    const listRooms = await request(app)
      .get(`/hotels/${hotelAId}/rooms?status=active`)
      .set('Authorization', `Bearer ${managerToken}`);
    expect(listRooms.status).toBe(200);
    expect(listRooms.body.data.length).toBe(5);
    expect(listRooms.body.data[0].room_type_name).toBe('Deluxe');
    expect(listRooms.body.data[0].floor_name).toBe('Floor 3');

    const statusChange = await request(app)
      .patch(`/hotels/${hotelAId}/rooms/${bulkOk.body.data[0].id}/status`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ status: 'out_of_service', notes: 'AC repair' });
    expect(statusChange.status).toBe(200);
    expect(statusChange.body.data.status).toBe('out_of_service');
  });

  it('enforces tax rule overlap rejection and effective-date lookup', async () => {
    const r1 = await request(app)
      .post(`/hotels/${hotelAId}/tax-rules`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        name: 'CGST',
        rate_percent: 6,
        applies_to: 'room',
        min_amount: 0,
        max_amount: 7500,
        is_inclusive: false,
        valid_from: '2026-01-01',
        valid_to: '2026-12-31',
      });
    expect(r1.status).toBe(201);
    taxRuleId = r1.body.data.id;

    const overlap = await request(app)
      .post(`/hotels/${hotelAId}/tax-rules`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        name: 'cgst',
        rate_percent: 9,
        applies_to: 'room',
        min_amount: 5000,
        max_amount: 15000,
        valid_from: '2026-06-01',
      });
    expect(overlap.status).toBe(409);

    const nonOverlap = await request(app)
      .post(`/hotels/${hotelAId}/tax-rules`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        name: 'CGST',
        rate_percent: 9,
        applies_to: 'room',
        min_amount: 7500.01,
        max_amount: null,
        valid_from: '2026-01-01',
        valid_to: '2026-12-31',
      });
    expect(nonOverlap.status).toBe(201);

    const effective = await getEffectiveTaxRules(hotelAId, '2026-07-01', 'room');
    expect(effective.length).toBe(2);
  });

  it('invalidates cached room types and settings on updates and manages images', async () => {
    const rtList1 = await request(app)
      .get(`/hotels/${hotelAId}/room-types`)
      .set('Authorization', `Bearer ${managerToken}`);
    expect(rtList1.status).toBe(200);
    expect(rtList1.body.data[0].name).toBe('Deluxe');
    expect(cache.get(`hotel:${hotelAId}:roomtypes`)).toBeDefined();

    const rtPatch = await request(app)
      .patch(`/hotels/${hotelAId}/room-types/${roomTypeAId}`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ name: 'Deluxe King' });
    expect(rtPatch.status).toBe(200);
    expect(cache.get(`hotel:${hotelAId}:roomtypes`)).toBeUndefined();

    const rtList2 = await request(app)
      .get(`/hotels/${hotelAId}/room-types`)
      .set('Authorization', `Bearer ${managerToken}`);
    expect(rtList2.status).toBe(200);
    expect(rtList2.body.data[0].name).toBe('Deluxe King');

    const badSetting = await request(app)
      .put(`/hotels/${hotelAId}/settings`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ unknown_key: true });
    expect(badSetting.status).toBe(400);

    const setOk = await request(app)
      .put(`/hotels/${hotelAId}/settings`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ date_format: 'DD/MM/YYYY', invoice_prefix: 'INV', default_tax_inclusive: false });
    expect(setOk.status).toBe(200);

    const getSet = await request(app)
      .get(`/hotels/${hotelAId}/settings`)
      .set('Authorization', `Bearer ${superToken}`);
    expect(getSet.status).toBe(200);
    expect(getSet.body.data.settings.invoice_prefix).toBe('INV');

    const img = await request(app)
      .post(`/hotels/${hotelAId}/images`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        room_type_id: roomTypeAId,
        url: 'https://example.com/deluxe.jpg',
        caption: 'Deluxe room view',
        sort_order: 1,
      });
    expect(img.status).toBe(201);
    imageId = img.body.data.id;

    const delImg = await request(app)
      .delete(`/hotels/${hotelAId}/images/${imageId}`)
      .set('Authorization', `Bearer ${superToken}`);
    expect(delImg.status).toBe(204);
  });
});
