import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../src/app.js';
import { pool, query } from '../src/database/db.js';
import { addDays, getHotelLocalDate } from '../src/common/dates.js';
import {
  enqueueWebhookDeliveries,
  processWebhookDeliveries,
  signOutboundWebhook,
} from '../src/modules/integrations/integrations.service.js';
import { assertSafeWebhookUrl } from '../src/modules/integrations/ssrf.js';

const RUN_TAG = `h${Date.now().toString().slice(-6)}`;
const HOTEL_A_CODE = `IA${RUN_TAG}`.slice(0, 10).toUpperCase();
const TODAY = getHotelLocalDate('Asia/Kolkata');

let superToken;
let hotelAId;
let room1Id;
let rtId;
let folioId;
let foodCodeId;
let integId;
let whSubId;
let agentId;
let agentToken;
let deptId;
let desigId;
let emp1Id;
let emp1UserId;
let emp1Token;
let emp1Refresh;
let mgrUserId;
let mgrToken;
let mgrRoleId;
let annualLeaveId;

async function cleanup() {
  if (hotelAId) {
    await query('DELETE FROM outbox_events WHERE hotel_id = $1', [hotelAId]);
    await query('DELETE FROM payslips WHERE run_id IN (SELECT id FROM payroll_runs WHERE hotel_id = $1)', [hotelAId]);
    await query('DELETE FROM payroll_runs WHERE hotel_id = $1', [hotelAId]);
    await query('DELETE FROM attendance_days WHERE hotel_id = $1', [hotelAId]);
    await query('DELETE FROM attendance_events WHERE hotel_id = $1', [hotelAId]);
    await query('DELETE FROM roster_entries WHERE hotel_id = $1', [hotelAId]);
    await query('DELETE FROM shift_templates WHERE hotel_id = $1', [hotelAId]);
    await query('DELETE FROM leave_requests WHERE employee_id IN (SELECT id FROM employees WHERE hotel_id = $1)', [hotelAId]);
    await query('DELETE FROM leave_balances WHERE employee_id IN (SELECT id FROM employees WHERE hotel_id = $1)', [hotelAId]);
    await query('DELETE FROM salary_structures WHERE employee_id IN (SELECT id FROM employees WHERE hotel_id = $1)', [hotelAId]);
    await query('DELETE FROM employee_documents WHERE employee_id IN (SELECT id FROM employees WHERE hotel_id = $1)', [hotelAId]);
    await query('DELETE FROM employee_assignments WHERE hotel_id = $1', [hotelAId]);
    await query('DELETE FROM employees WHERE hotel_id = $1', [hotelAId]);
    await query('DELETE FROM lock_commands WHERE hotel_id = $1', [hotelAId]);
    await query('DELETE FROM lock_agents WHERE hotel_id = $1', [hotelAId]);
    await query('DELETE FROM statutory_submissions WHERE hotel_id = $1', [hotelAId]);
    await query('DELETE FROM accounting_export_lines WHERE integration_id IN (SELECT id FROM integrations WHERE hotel_id = $1)', [hotelAId]);
    await query('DELETE FROM accounting_export_batches WHERE hotel_id = $1', [hotelAId]);
    await query('DELETE FROM accounting_account_maps WHERE integration_id IN (SELECT id FROM integrations WHERE hotel_id = $1)', [hotelAId]);
    await query('DELETE FROM integration_logs WHERE integration_id IN (SELECT id FROM integrations WHERE hotel_id = $1)', [hotelAId]);
    await query('DELETE FROM integrations WHERE hotel_id = $1', [hotelAId]);
    await query('DELETE FROM webhook_subscriptions WHERE hotel_id = $1', [hotelAId]);
    await query('DELETE FROM folio_transactions WHERE hotel_id = $1', [hotelAId]);
    await query('DELETE FROM folios WHERE hotel_id = $1', [hotelAId]);
    await query('DELETE FROM hotels WHERE id = $1', [hotelAId]);
  }
  if (desigId) await query('DELETE FROM designations WHERE id = $1', [desigId]);
  if (deptId) await query('DELETE FROM departments WHERE id = $1', [deptId]);
  const uIds = [emp1UserId, mgrUserId].filter(Boolean);
  if (uIds.length > 0) await query('DELETE FROM users WHERE id = ANY($1::uuid[])', [uIds]);
  if (mgrRoleId) await query('DELETE FROM roles WHERE id = $1', [mgrRoleId]);
  await query('DELETE FROM audit_logs WHERE meta::text LIKE $1', [`%${RUN_TAG}%`]);
  await query('DELETE FROM refresh_tokens WHERE revoked_at IS NOT NULL');
}

describe('Domains 14 & 15: Integrations, HR, and Staff', () => {
  beforeAll(async () => {
    const loginRes = await request(app)
      .post('/auth/login')
      .send({ email: process.env.SUPERADMIN_EMAIL, password: process.env.SUPERADMIN_PASSWORD });
    superToken = loginRes.body.accessToken;

    hotelAId = (await request(app)
      .post('/hotels')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: `IntHR Hotel ${RUN_TAG}`, code: HOTEL_A_CODE, timezone: 'Asia/Kolkata', currency_code: 'INR', country_code: 'IN' })).body.data.id;

    rtId = (await request(app)
      .post(`/hotels/${hotelAId}/room-types`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ code: `RT${RUN_TAG}`.slice(0, 10).toUpperCase(), name: 'Standard', base_occupancy: 2, max_adults: 2, max_children: 0, max_occupancy: 2 })).body.data.id;

    room1Id = (await request(app)
      .post(`/hotels/${hotelAId}/rooms`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ room_type_id: rtId, room_number: '101' })).body.data.id;

    // Seed charge codes & open a folio with one FOOD charge (1000)
    await request(app)
      .post(`/hotels/${hotelAId}/folios`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ folio_type: 'master' })
      .then(async (r) => {
        folioId = r.body.data.id;
      });
    const ccRes = await request(app)
      .get(`/hotels/${hotelAId}/charge-codes`)
      .set('Authorization', `Bearer ${superToken}`);
    foodCodeId = ccRes.body.data.find((c) => c.code === 'FOOD')?.id;
    if (!foodCodeId) {
      foodCodeId = (await request(app)
        .post(`/hotels/${hotelAId}/charge-codes`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ code: 'FOOD', name: 'Food', category: 'food' })).body.data.id;
    }
    await request(app)
      .post(`/hotels/${hotelAId}/folios/${folioId}/charges`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ charge_code_id: foodCodeId, quantity: 1, unit_amount: 1000 });

    const ltRes = await request(app).get('/leave-types').set('Authorization', `Bearer ${superToken}`);
    annualLeaveId = ltRes.body.data.find((l) => l.code === 'ANNUAL').id;

    // Manager role & user for maker-checker approvals
    mgrRoleId = (await request(app)
      .post('/roles')
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        name: `HRMgr_${RUN_TAG}`,
        permissions: ['leave.read', 'leave.approve', 'attendance.read', 'attendance.edit', 'payroll.run', 'payroll.approve', 'payroll.read'],
      })).body.data.id;
    mgrUserId = (await request(app)
      .post('/users')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ email: `hrmgr_${RUN_TAG}@example.com`, password: 'Password123!', name: 'HR Manager' })).body.data.id;
    await request(app)
      .put(`/users/${mgrUserId}/roles`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ assignments: [{ roleId: mgrRoleId, hotelId: hotelAId }] });
    mgrToken = (await request(app).post('/auth/login').send({ email: `hrmgr_${RUN_TAG}@example.com`, password: 'Password123!' })).body.accessToken;
  }, 30_000);

  afterAll(async () => {
    await cleanup();
    await pool.end();
  }, 30_000);

  it('Integrations: SSRF guard, write-only secrets, accounting export no-double-export + void, lock agent priority, webhooks', async () => {
    // 1. SSRF URL validation
    expect(() => assertSafeWebhookUrl('http://example.com/hook')).toThrow();
    expect(() => assertSafeWebhookUrl('https://localhost/hook')).toThrow();
    expect(() => assertSafeWebhookUrl('https://127.0.0.1/hook')).toThrow();
    expect(() => assertSafeWebhookUrl('https://169.254.169.254/latest')).toThrow();
    expect(() => assertSafeWebhookUrl('https://192.168.1.10/hook')).toThrow();
    expect(() => assertSafeWebhookUrl('https://10.0.0.5/hook')).toThrow();
    expect(assertSafeWebhookUrl('https://partner.example.com/webhook')).toBe('https://partner.example.com/webhook');

    // 2. Integration registry (secrets encrypted & write-only)
    const iRes = await request(app)
      .post(`/hotels/${hotelAId}/integrations`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ integration_type: 'accounting', provider: 'tally', name: 'Tally Main', secrets: { apiKey: 'secret-123' }, status: 'active' });
    expect(iRes.status).toBe(201);
    integId = iRes.body.data.id;
    expect(iRes.body.data.secrets_encrypted).toBeUndefined();
    expect(iRes.body.data.apiKey).toBeUndefined();

    // 3. Accounting preview detects missing mapping; export blocks with 400
    const prevMissing = await request(app)
      .get(`/hotels/${hotelAId}/accounting/preview?integrationId=${integId}&from=${TODAY}&to=${TODAY}`)
      .set('Authorization', `Bearer ${superToken}`);
    expect(prevMissing.status).toBe(200);
    expect(prevMissing.body.data.missing_mappings).toContain('charge_code:FOOD');

    expect(
      (await request(app)
        .post(`/hotels/${hotelAId}/accounting/export`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ integration_id: integId, from: TODAY, to: TODAY, format: 'tally_xml' })).status
    ).toBe(400);

    // Map FOOD -> 4001 -> export succeeds, balanced, no double export!
    await request(app)
      .put(`/hotels/${hotelAId}/integrations/${integId}/account-maps`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ maps: [{ source_type: 'charge_code', source_key: 'FOOD', account_code: '4001', account_name: 'F&B Revenue' }] });

    const exp1 = await request(app)
      .post(`/hotels/${hotelAId}/accounting/export`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ integration_id: integId, from: TODAY, to: TODAY, format: 'tally_xml' });
    expect(exp1.status).toBe(201);
    expect(Number(exp1.body.data.total_debit)).toBe(Number(exp1.body.data.total_credit));
    expect(exp1.body.data.checksum).toBeTruthy();

    // Double export finds no unexported lines -> 409
    expect(
      (await request(app)
        .post(`/hotels/${hotelAId}/accounting/export`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ integration_id: integId, from: TODAY, to: TODAY, format: 'tally_xml' })).status
    ).toBe(409);

    // Void frees lines -> re-export succeeds
    expect(
      (await request(app).post(`/hotels/${hotelAId}/accounting/batches/${exp1.body.data.id}/void`).set('Authorization', `Bearer ${superToken}`)).status
    ).toBe(200);
    expect(
      (await request(app)
        .post(`/hotels/${hotelAId}/accounting/export`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ integration_id: integId, from: TODAY, to: TODAY, format: 'generic_csv' })).status
    ).toBe(201);

    // 4. Door lock agent (outbound authenticated, revoke prioritized ahead of encode)
    const agRes = await request(app)
      .post(`/hotels/${hotelAId}/lock-agents`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: 'Lobby Bridge' });
    expect(agRes.status).toBe(201);
    agentId = agRes.body.data.id;
    agentToken = agRes.body.data.agent_token;

    await request(app)
      .post(`/hotels/${hotelAId}/lock-commands`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ room_id: room1Id, command: 'encode' });
    await request(app)
      .post(`/hotels/${hotelAId}/lock-commands`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ room_id: room1Id, command: 'revoke' });

    const polled = await request(app).post('/agents/locks/poll').set('x-agent-token', agentToken);
    expect(polled.status).toBe(200);
    expect(polled.body.data.command).toBe('revoke'); // revoke prioritized!

    expect(
      (await request(app)
        .post(`/agents/locks/commands/${polled.body.data.id}/complete`)
        .set('x-agent-token', agentToken)
        .send({ success: true })).status
    ).toBe(200);

    // 5. Outbound webhooks: SSRF rejected, valid signed delivery & signature verified
    expect(
      (await request(app)
        .post('/webhook-subscriptions')
        .set('Authorization', `Bearer ${superToken}`)
        .send({ hotel_id: hotelAId, name: 'Bad', url: 'https://127.0.0.1/evil', event_types: ['reservation.confirmed'] })).status
    ).toBe(400);

    const subRes = await request(app)
      .post('/webhook-subscriptions')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ hotel_id: hotelAId, name: 'Partner Hook', url: 'https://partner.example.com/hook', event_types: ['reservation.confirmed'] });
    expect(subRes.status).toBe(201);
    whSubId = subRes.body.data.id;
    const whSecret = subRes.body.data.secret;

    await enqueueWebhookDeliveries({ id: `evt-${RUN_TAG}`, hotel_id: hotelAId, event_type: 'reservation.confirmed', payload: { confirmation_no: 'RES-1' } });
    let capturedSig = null;
    const dRes = await processWebhookDeliveries(10, 3, async ({ headers, body }) => {
      capturedSig = headers['x-webhook-signature'];
      const expected = signOutboundWebhook(whSecret, headers['x-webhook-timestamp'], body);
      expect(capturedSig).toBe(expected);
      return { status: 200 };
    });
    expect(dRes.delivered).toBe(1);
  });

  it('HR: hire, roster duplicate guard, attendance, leave overlap & no self-approval, payroll immutability, termination revokes access immediately', async () => {
    deptId = (await request(app).post('/departments').set('Authorization', `Bearer ${superToken}`).send({ name: `FrontOffice_${RUN_TAG}` })).body.data.id;
    desigId = (await request(app).post('/designations').set('Authorization', `Bearer ${superToken}`).send({ department_id: deptId, title: 'Executive' })).body.data.id;

    // Hire employee with encrypted bank details (never returned!)
    const eRes = await request(app)
      .post('/employees')
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        hotel_id: hotelAId,
        department_id: deptId,
        designation_id: desigId,
        first_name: 'Rohan',
        last_name: 'Mehta',
        email: `rohan_${RUN_TAG}@example.com`,
        join_date: TODAY,
        bank_details: { account_no: '1234567890', ifsc: 'HDFC0001' },
      });
    expect(eRes.status).toBe(201);
    emp1Id = eRes.body.data.id;
    expect(eRes.body.data.bank_details_encrypted).toBeUndefined();
    expect(eRes.body.data.bank_details).toBeUndefined();

    // Create linked login account & log in
    const cuRes = await request(app)
      .post(`/employees/${emp1Id}/create-user`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ email: `rohan_${RUN_TAG}@example.com`, password: 'Password123!', role_ids: [mgrRoleId] });
    expect(cuRes.status).toBe(201);
    emp1UserId = cuRes.body.data.id;

    const lEmp = await request(app).post('/auth/login').send({ email: `rohan_${RUN_TAG}@example.com`, password: 'Password123!' });
    expect(lEmp.status).toBe(200);
    emp1Token = lEmp.body.accessToken;
    emp1Refresh = lEmp.headers['set-cookie'];

    // Roster unique guard
    const stRes = await request(app)
      .post(`/hotels/${hotelAId}/shift-templates`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: 'Morning', start_time: '07:00', end_time: '15:00' });
    expect(
      (await request(app)
        .put(`/hotels/${hotelAId}/roster`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ entries: [{ employee_id: emp1Id, work_date: TODAY, shift_id: stRes.body.data.id }] })).status
    ).toBe(201);
    expect(
      (await request(app)
        .put(`/hotels/${hotelAId}/roster`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ entries: [{ employee_id: emp1Id, work_date: TODAY, shift_id: stRes.body.data.id }] })).status
    ).toBe(409);

    // Attendance clock-in/out & self-correction blocked
    expect((await request(app).post('/me/attendance/clock-in').set('Authorization', `Bearer ${emp1Token}`).send({})).status).toBe(201);
    expect((await request(app).post('/me/attendance/clock-out').set('Authorization', `Bearer ${emp1Token}`).send({})).status).toBe(201);
    expect(
      (await request(app)
        .post(`/hotels/${hotelAId}/attendance/${emp1Id}/${TODAY}/correct`)
        .set('Authorization', `Bearer ${emp1Token}`)
        .send({ worked_minutes: 480, reason: 'Self fix' })).status
    ).toBe(403);

    // Leave request, overlap rejection (23P01 -> 409), no self-approval (403), manager approves -> roster marked 'leave'
    const d1 = addDays(TODAY, 2);
    const d2 = addDays(TODAY, 3);
    const lr1 = await request(app)
      .post('/me/leave-requests')
      .set('Authorization', `Bearer ${emp1Token}`)
      .send({ leave_type_id: annualLeaveId, from_date: d1, to_date: d2, days: 2, reason: 'Trip' });
    expect(lr1.status).toBe(201);

    expect(
      (await request(app)
        .post('/me/leave-requests')
        .set('Authorization', `Bearer ${emp1Token}`)
        .send({ leave_type_id: annualLeaveId, from_date: d1, to_date: d1, days: 1 })).status
    ).toBe(409);

    // Cannot approve own leave
    expect(
      (await request(app)
        .post(`/hotels/${hotelAId}/leave-requests/${lr1.body.data.id}/decision`)
        .set('Authorization', `Bearer ${emp1Token}`)
        .send({ decision: 'approved' })).status
    ).toBe(403);

    // Manager approves
    expect(
      (await request(app)
        .post(`/hotels/${hotelAId}/leave-requests/${lr1.body.data.id}/decision`)
        .set('Authorization', `Bearer ${mgrToken}`)
        .send({ decision: 'approved' })).status
    ).toBe(200);

    // Salary & payroll immutability + no self-approval
    await request(app)
      .put(`/employees/${emp1Id}/salary`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        effective_from: TODAY,
        currency_code: 'INR',
        base_amount: 30000,
        components: [
          { name: 'HRA', type: 'earning', mode: 'percent', value: 20 },
          { name: 'PF', type: 'deduction', mode: 'fixed', value: 1800 },
        ],
      });

    const prRes = await request(app)
      .post(`/hotels/${hotelAId}/payroll-runs`)
      .set('Authorization', `Bearer ${mgrToken}`)
      .send({ period: TODAY.slice(0, 7) });
    expect(prRes.status).toBe(201);
    const runId = prRes.body.data.id;

    // Duplicate period rejected
    expect(
      (await request(app).post(`/hotels/${hotelAId}/payroll-runs`).set('Authorization', `Bearer ${mgrToken}`).send({ period: TODAY.slice(0, 7) })).status
    ).toBe(409);

    const calcRes = await request(app)
      .post(`/hotels/${hotelAId}/payroll-runs/${runId}/calculate`)
      .set('Authorization', `Bearer ${mgrToken}`);
    expect(calcRes.status).toBe(200);
    expect(Number(calcRes.body.data.total_gross)).toBe(36000);
    expect(Number(calcRes.body.data.total_net)).toBe(34200);

    // Creator cannot approve own payroll run
    expect(
      (await request(app).post(`/hotels/${hotelAId}/payroll-runs/${runId}/approve`).set('Authorization', `Bearer ${mgrToken}`)).status
    ).toBe(403);

    // Separate approver approves -> payslips immutable!
    expect(
      (await request(app).post(`/hotels/${hotelAId}/payroll-runs/${runId}/approve`).set('Authorization', `Bearer ${superToken}`)).status
    ).toBe(200);
    expect(
      (await request(app).post(`/hotels/${hotelAId}/payroll-runs/${runId}/calculate`).set('Authorization', `Bearer ${superToken}`)).status
    ).toBe(409);

    // Employee sees own payslip
    const myPs = await request(app).get('/me/payslips').set('Authorization', `Bearer ${emp1Token}`);
    expect(myPs.status).toBe(200);
    expect(myPs.body.data.length).toBe(1);

    // Terminate employee -> EXISTING access token immediately returns 401, login returns 401!
    const termRes = await request(app)
      .post(`/employees/${emp1Id}/terminate`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ termination_date: TODAY, reason: 'Resigned' });
    expect(termRes.status).toBe(200);
    expect(termRes.body.data.user_deactivated).toBe(true);
    expect(termRes.body.data.revoked_sessions).toBeGreaterThanOrEqual(1);

    expect((await request(app).get('/me/payslips').set('Authorization', `Bearer ${emp1Token}`)).status).toBe(401);
    expect(
      (await request(app).post('/auth/login').send({ email: `rohan_${RUN_TAG}@example.com`, password: 'Password123!' })).status
    ).toBe(401);
    expect(emp1Refresh).toBeTruthy();
  });
});
