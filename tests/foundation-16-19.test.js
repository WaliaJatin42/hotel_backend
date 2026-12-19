import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../src/app.js';
import { pool, query } from '../src/database/db.js';
import { generateTotpCode } from '../src/modules/security/totp.js';
import {
  expirePendingApprovals,
  guardApproval,
  registerApprovalHandler,
} from '../src/modules/approvals/approvals.service.js';

const RUN_TAG = `f${Date.now().toString().slice(-6)}`;
const HOTEL_CODE = `F${RUN_TAG}`.slice(0, 10).toUpperCase();

let superToken;
let hotelId;
let userAId;
let userBId;
let userAToken;
let userBToken;
let roleId;
let policyId;
let executedCount = 0;
let importJobIds = [];

async function cleanup() {
  if (importJobIds.length > 0) {
    await query('DELETE FROM import_external_ids WHERE job_id = ANY($1::uuid[])', [importJobIds]);
    await query('DELETE FROM import_rows WHERE job_id = ANY($1::uuid[])', [importJobIds]);
    await query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [importJobIds]);
  }
  if (hotelId) {
    await query('DELETE FROM reservations WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM rooms WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM room_types WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM approval_requests WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM approval_policies WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM numbering_formats WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM setting_history WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM settings WHERE hotel_id = $1', [hotelId]);
    await query('DELETE FROM hotels WHERE id = $1', [hotelId]);
  }
  if (policyId) await query('DELETE FROM approval_policies WHERE id = $1', [policyId]);
  await query(`DELETE FROM setting_history WHERE reason = $1`, [`test_${RUN_TAG}`]);
  await query(`DELETE FROM settings WHERE scope_type = 'group' AND key = 'branding.date_format'`);
  const uIds = [userAId, userBId].filter(Boolean);
  if (uIds.length > 0) {
    await query('DELETE FROM login_events WHERE user_id = ANY($1::uuid[])', [uIds]);
    await query('DELETE FROM user_tokens WHERE user_id = ANY($1::uuid[])', [uIds]);
    await query('DELETE FROM user_mfa_factors WHERE user_id = ANY($1::uuid[])', [uIds]);
    await query('DELETE FROM user_recovery_codes WHERE user_id = ANY($1::uuid[])', [uIds]);
    await query('DELETE FROM password_history WHERE user_id = ANY($1::uuid[])', [uIds]);
    await query('DELETE FROM users WHERE id = ANY($1::uuid[])', [uIds]);
  }
  if (roleId) await query('DELETE FROM roles WHERE id = $1', [roleId]);
  await query('DELETE FROM audit_logs WHERE meta::text LIKE $1', [`%${RUN_TAG}%`]);
  await query('DELETE FROM refresh_tokens WHERE revoked_at IS NOT NULL');
}

describe('Domains 16–19: Security, Approvals, Settings, and Data Import', () => {
  beforeAll(async () => {
    const loginRes = await request(app)
      .post('/auth/login')
      .send({ email: process.env.SUPERADMIN_EMAIL, password: process.env.SUPERADMIN_PASSWORD });
    superToken = loginRes.body.accessToken;

    hotelId = (await request(app)
      .post('/hotels')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: `Found Hotel ${RUN_TAG}`, code: HOTEL_CODE, timezone: 'Asia/Kolkata', currency_code: 'INR' })).body.data.id;

    roleId = (await request(app)
      .post('/roles')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: `ApprRole_${RUN_TAG}`, permissions: ['approval.decide', 'approval.read'] })).body.data.id;

    userAId = (await request(app)
      .post('/users')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ email: `seca_${RUN_TAG}@example.com`, password: 'StrongPassword1!', name: 'Sec User A' })).body.data.id;
    userBId = (await request(app)
      .post('/users')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ email: `secb_${RUN_TAG}@example.com`, password: 'StrongPassword1!', name: 'Sec User B' })).body.data.id;

    await request(app)
      .put(`/users/${userAId}/roles`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ assignments: [{ roleId, hotelId: null }] });
    await request(app)
      .put(`/users/${userBId}/roles`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ assignments: [{ roleId, hotelId: null }] });

    const [la, lb] = await Promise.all([
      request(app).post('/auth/login').send({ email: `seca_${RUN_TAG}@example.com`, password: 'StrongPassword1!' }),
      request(app).post('/auth/login').send({ email: `secb_${RUN_TAG}@example.com`, password: 'StrongPassword1!' }),
    ]);
    userAToken = la.body.accessToken;
    userBToken = lb.body.accessToken;
  }, 30_000);

  afterAll(async () => {
    await cleanup();
    await pool.end();
  }, 30_000);

  it('Staff Security: generic forgot-password, single-use reset, password history, TOTP MFA & bypass block, force logout', async () => {
    // 1. Generic forgot-password response regardless of email existence
    const f1 = await request(app).post('/auth/forgot-password').send({ email: `seca_${RUN_TAG}@example.com` });
    const f2 = await request(app).post('/auth/forgot-password').send({ email: `nope_${RUN_TAG}@example.com` });
    expect(f1.status).toBe(200);
    expect(f1.body).toEqual(f2.body);

    // 2. Admin reset link -> single-use reset -> password history check -> old JWT invalidated!
    const rl = await request(app)
      .post(`/users/${userAId}/send-reset-link`)
      .set('Authorization', `Bearer ${superToken}`);
    expect(rl.status).toBe(200);
    const resetToken = rl.body.data.token;
    expect(resetToken).toBeTruthy();

    // Common password rejected
    expect(
      (await request(app).post('/auth/reset-password').send({ token: resetToken, new_password: 'password123' })).status
    ).toBe(400);

    // Valid reset succeeds
    expect(
      (await request(app).post('/auth/reset-password').send({ token: resetToken, new_password: 'NewStrongPassword2!' })).status
    ).toBe(200);

    // Reusing reset token fails
    expect(
      (await request(app).post('/auth/reset-password').send({ token: resetToken, new_password: 'NewStrongPassword3!' })).status
    ).toBe(400);

    // Old access token immediately invalid (token_version bumped!)
    expect((await request(app).get('/me/sessions').set('Authorization', `Bearer ${userAToken}`)).status).toBe(401);

    // Re-login with new password
    const l2 = await request(app).post('/auth/login').send({ email: `seca_${RUN_TAG}@example.com`, password: 'NewStrongPassword2!' });
    expect(l2.status).toBe(200);
    userAToken = l2.body.accessToken;

    // Cannot reuse recent password via change-password
    expect(
      (await request(app)
        .post('/me/change-password')
        .set('Authorization', `Bearer ${userAToken}`)
        .send({ current_password: 'NewStrongPassword2!', new_password: 'NewStrongPassword2!' })).status
    ).toBe(400);

    // 3. TOTP MFA setup + confirm + 2-step login + bypass block + one-time recovery code
    const setupRes = await request(app).post('/me/mfa/setup').set('Authorization', `Bearer ${userAToken}`);
    expect(setupRes.status).toBe(200);
    const secret = setupRes.body.data.secret;
    const validCode = generateTotpCode(secret);

    const confRes = await request(app)
      .post('/me/mfa/confirm')
      .set('Authorization', `Bearer ${userAToken}`)
      .send({ code: validCode });
    expect(confRes.status).toBe(200);
    expect(confRes.body.data.recovery_codes).toHaveLength(8);
    const oneRecovery = confRes.body.data.recovery_codes[0];

    // Login now returns MFA challenge
    const mfaChallenge = await request(app)
      .post('/auth/login')
      .send({ email: `seca_${RUN_TAG}@example.com`, password: 'NewStrongPassword2!' });
    expect(mfaChallenge.status).toBe(200);
    expect(mfaChallenge.body.mfa_required).toBe(true);
    const mfaToken = mfaChallenge.body.mfa_token;

    // MFA-pending token CANNOT access protected routes!
    expect((await request(app).get('/me/sessions').set('Authorization', `Bearer ${mfaToken}`)).status).toBe(401);

    // Verify with one-time recovery code works ONCE
    const v1 = await request(app).post('/auth/mfa/verify').send({ mfa_token: mfaToken, code: oneRecovery });
    expect(v1.status).toBe(200);
    expect(v1.body.accessToken).toBeTruthy();

    // Same recovery code fails second time
    const v2 = await request(app).post('/auth/mfa/verify').send({ mfa_token: mfaToken, code: oneRecovery });
    expect(v2.status).toBe(401);

    // 4. Force logout immediately kills token
    const flRes = await request(app)
      .post(`/users/${userBId}/force-logout`)
      .set('Authorization', `Bearer ${superToken}`);
    expect(flRes.status).toBe(200);
    expect((await request(app).get('/me/sessions').set('Authorization', `Bearer ${userBToken}`)).status).toBe(401);

    // Login events recorded
    const evRes = await request(app).get(`/security/login-events?userId=${userAId}`).set('Authorization', `Bearer ${superToken}`);
    expect(evRes.status).toBe(200);
    expect(evRes.body.data.length).toBeGreaterThanOrEqual(2);
  }, 20_000);

  it('Approvals: policy guard, no self-approval, single execution, duplicate decision guard, expiry', async () => {
    executedCount = 0;
    const actionKey = `test.adjust.${RUN_TAG}`;
    registerApprovalHandler(actionKey, async () => {
      executedCount += 1;
    });

    const pRes = await request(app)
      .post('/approval-policies')
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        hotel_id: hotelId,
        action_key: actionKey,
        name: 'High Adjust',
        conditions: { amount_gte: 5000 },
        steps: [{ permission: 'approval.decide', min_approvals: 1 }],
        expires_after_hours: 24,
      });
    expect(pRes.status).toBe(201);
    policyId = pRes.body.data.id;

    // Below threshold -> proceeds immediately
    const low = await guardApproval(actionKey, {
      hotelId, actor: { id: userAId, isSuperAdmin: false }, amount: 1000, summary: 'Small adj',
    });
    expect(low.proceed).toBe(true);

    // Above threshold -> pending request
    const high = await guardApproval(actionKey, {
      hotelId, actor: { id: userAId, isSuperAdmin: false }, amount: 8000, summary: 'Big adj',
    });
    expect(high.proceed).toBe(false);
    const reqId = high.request.id;

    // Re-login userB so we have a fresh token
    const lb = await request(app).post('/auth/login').send({ email: `secb_${RUN_TAG}@example.com`, password: 'StrongPassword1!' });
    const freshB = lb.body.accessToken;

    // Requester cannot self-approve
    expect(
      (await request(app).post(`/approvals/${reqId}/decision`).set('Authorization', `Bearer ${userAToken}`).send({ decision: 'approve' })).status
    ).toBe(403);

    // Separate approver approves -> executes ONCE
    const dec = await request(app)
      .post(`/approvals/${reqId}/decision`)
      .set('Authorization', `Bearer ${freshB}`)
      .send({ decision: 'approve', note: 'OK' });
    expect(dec.status).toBe(200);
    expect(dec.body.data.status).toBe('executed');
    expect(executedCount).toBe(1);

    // Double decision blocked
    expect(
      (await request(app).post(`/approvals/${reqId}/decision`).set('Authorization', `Bearer ${freshB}`).send({ decision: 'approve' })).status
    ).toBe(409);

    // Expiry job expires past-due requests
    const stale = await guardApproval(actionKey, {
      hotelId, actor: { id: userAId, isSuperAdmin: false }, amount: 9000, summary: 'Old adj',
    });
    await query(`UPDATE approval_requests SET expires_at = NOW() - INTERVAL '1 hour' WHERE id = $1`, [stale.request.id]);
    await expirePendingApprovals();
    const { rows: stRows } = await query('SELECT status FROM approval_requests WHERE id = $1', [stale.request.id]);
    expect(stRows[0].status).toBe('expired');
  });

  it('Settings & Admin: registry validation, layered override, optimistic version, history, revert & numbering', async () => {
    // Unknown key rejected
    expect(
      (await request(app).put(`/hotels/${hotelId}/config`).set('Authorization', `Bearer ${superToken}`).send({ key: 'fake.key', value: true })).status
    ).toBe(400);

    // Group override
    expect(
      (await request(app).put('/settings/group').set('Authorization', `Bearer ${superToken}`).send({ key: 'branding.date_format', value: 'YYYY-MM-DD', reason: `test_${RUN_TAG}` })).status
    ).toBe(200);

    const g1 = await request(app).get(`/hotels/${hotelId}/config`).set('Authorization', `Bearer ${superToken}`);
    expect(g1.body.data['branding.date_format'].source).toBe('group');
    expect(g1.body.data['branding.date_format'].value).toBe('YYYY-MM-DD');

    // Hotel override
    const h1 = await request(app)
      .put(`/hotels/${hotelId}/config`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ key: 'branding.date_format', value: 'MM/DD/YYYY', reason: `test_${RUN_TAG}` });
    expect(h1.status).toBe(200);
    expect(h1.body.data.version).toBe(1);

    // Version conflict -> 409
    expect(
      (await request(app)
        .put(`/hotels/${hotelId}/config`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ key: 'branding.date_format', value: 'DD/MM/YYYY', expected_version: 99 })).status
    ).toBe(409);

    // Revert falls back to group
    expect(
      (await request(app).delete(`/hotels/${hotelId}/config/branding.date_format`).set('Authorization', `Bearer ${superToken}`)).status
    ).toBe(204);
    const g2 = await request(app).get(`/hotels/${hotelId}/config`).set('Authorization', `Bearer ${superToken}`);
    expect(g2.body.data['branding.date_format'].source).toBe('group');

    // Numbering formats
    expect(
      (await request(app)
        .put(`/hotels/${hotelId}/numbering`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ doc_type: 'INV', prefix: 'INV', pattern: '{PREFIX}-{YYYY}-{N:6}', reset_period: 'year' })).status
    ).toBe(200);
  });

  it('Data Import: dry-run validation, commit idempotency, historical reservation, rollback', async () => {
    // 1. Template download
    const tpl = await request(app).get('/imports/templates/room_types').set('Authorization', `Bearer ${superToken}`);
    expect(tpl.status).toBe(200);
    expect(tpl.body.data.columns).toContain('code');

    // 2. Validate with 1 valid + 1 invalid row -> NOTHING written to live room_types
    const j1 = await request(app)
      .post('/imports')
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        hotel_id: hotelId,
        entity_type: 'room_types',
        external_system: `leg_${RUN_TAG}`,
        rows: [
          { external_id: `RT-${RUN_TAG}`, code: `DLX${RUN_TAG}`.slice(0, 10), name: 'Deluxe Imported', base_occupancy: 2, max_adults: 2, max_children: 1, max_occupancy: 3 },
          { external_id: `BAD-${RUN_TAG}`, code: 'BAD', name: 'Bad', base_occupancy: 4, max_adults: 2, max_children: 0, max_occupancy: 2 },
        ],
      });
    expect(j1.status).toBe(201);
    expect(j1.body.data.valid_rows).toBe(1);
    expect(j1.body.data.invalid_rows).toBe(1);
    importJobIds.push(j1.body.data.id);

    const { rowCount: liveBefore } = await query('SELECT 1 FROM room_types WHERE hotel_id = $1', [hotelId]);
    expect(liveBefore).toBe(0);

    // 3. Commit creates 1 room type
    const c1 = await request(app).post(`/imports/${j1.body.data.id}/commit`).set('Authorization', `Bearer ${superToken}`);
    expect(c1.status).toBe(200);
    const e1 = await request(app).get(`/imports/${j1.body.data.id}/errors`).set('Authorization', `Bearer ${superToken}`);
    expect(c1.body.data.imported_rows, JSON.stringify(e1.body.data)).toBe(1);

    // 4. Re-importing same external_id updates without duplicating
    const j2 = await request(app)
      .post('/imports')
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        hotel_id: hotelId,
        entity_type: 'room_types',
        external_system: `leg_${RUN_TAG}`,
        rows: [{ external_id: `RT-${RUN_TAG}`, code: `DLX${RUN_TAG}`.slice(0, 10), name: 'Deluxe Renamed', base_occupancy: 2, max_adults: 2, max_children: 2, max_occupancy: 4 }],
      });
    importJobIds.push(j2.body.data.id);
    await request(app).post(`/imports/${j2.body.data.id}/commit`).set('Authorization', `Bearer ${superToken}`);

    const { rows: rtAfter } = await query('SELECT name, max_occupancy FROM room_types WHERE hotel_id = $1', [hotelId]);
    expect(rtAfter).toHaveLength(1);
    expect(rtAfter[0].name).toBe('Deluxe Renamed');

    // 5. Past reservation imported as historical (does NOT touch inventory)
    const jRes = await request(app)
      .post('/imports')
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        hotel_id: hotelId,
        entity_type: 'reservations',
        external_system: `leg_${RUN_TAG}`,
        rows: [{ external_id: `HIST-${RUN_TAG}`, contact_name: 'Old Guest', contact_email: `old_${RUN_TAG}@example.com`, room_type_code: 'DLX', rate_plan_code: 'BAR', check_in: '2024-01-01', check_out: '2024-01-03', adults: 2, total_amount: 5000 }],
      });
    importJobIds.push(jRes.body.data.id);
    const cRes = await request(app).post(`/imports/${jRes.body.data.id}/commit`).set('Authorization', `Bearer ${superToken}`);
    expect(cRes.body.data.imported_rows).toBe(1);
    const { rows: histRow } = await query('SELECT is_historical FROM reservations WHERE hotel_id = $1', [hotelId]);
    expect(histRow[0].is_historical).toBe(true);

    // 6. Rollback deletes created room_type cleanly
    const rb = await request(app).post(`/imports/${j1.body.data.id}/rollback`).set('Authorization', `Bearer ${superToken}`);
    expect(rb.status).toBe(200);
    expect(rb.body.data.status).toBe('rolled_back');
    const { rowCount: rtLeft } = await query('SELECT 1 FROM room_types WHERE hotel_id = $1', [hotelId]);
    expect(rtLeft).toBe(0);
  });
});
