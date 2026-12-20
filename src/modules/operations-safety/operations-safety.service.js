import { query, tx } from '../../database/db.js';
import { AppError } from '../../common/errors.js';
import { writeAuditLog } from '../../common/audit.js';
import { nextDocumentNumber, formatDocumentNumber } from '../../common/document-counters.js';
import { assertUuid, mapPgError, round2 } from '../../common/crud-helpers.js';

// ---------- Domain 39: Security & Safety ----------
export async function listIncidents(hotelId, includeConfidential = false) {
  const { rows } = includeConfidential
    ? await query(`SELECT * FROM incidents WHERE hotel_id = $1 ORDER BY occurred_at DESC LIMIT 200`, [hotelId])
    : await query(`SELECT * FROM incidents WHERE hotel_id = $1 AND is_confidential = FALSE ORDER BY occurred_at DESC LIMIT 200`, [hotelId]);
  return rows;
}
export async function createIncident(hotelId, data, actorId) {
  const created = await tx(async (client) => {
    const year = String(new Date().getUTCFullYear());
    const seq = await nextDocumentNumber(client, hotelId, 'INC', year);
    const no = formatDocumentNumber('INC', year, seq);
    const { rows } = await client.query(
      `INSERT INTO incidents (
         hotel_id, incident_no, incident_type, severity, occurred_at, location, room_id, description,
         involved, evidence_keys, police_report_no, is_confidential, reported_by
       ) VALUES ($1,$2,$3,$4,$5::timestamptz,$6,$7,$8,$9::jsonb,$10,$11,$12,$13) RETURNING *`,
      [hotelId, no, data.incidentType, data.severity, data.occurredAt, data.location ?? null, data.roomId ?? null, data.description, JSON.stringify(data.involved), data.evidenceKeys, data.policeReportNo ?? null, data.isConfidential, actorId]
    );
    return rows[0];
  });
  await writeAuditLog({ actorId, hotelId, action: 'incident.create', entity: 'incident', entityId: created.id, meta: { incidentNo: created.incident_no } });
  return created;
}
export async function closeIncident(hotelId, id, actorId) {
  assertUuid(id, 'incident id');
  const { rows } = await query(`UPDATE incidents SET status = 'closed', closed_at = now() WHERE id = $1 AND hotel_id = $2 RETURNING *`, [id, hotelId]);
  if (!rows[0]) throw new AppError(404, 'Incident not found');
  await writeAuditLog({ actorId, hotelId, action: 'incident.close', entity: 'incident', entityId: id });
  return rows[0];
}
export async function listVisitorLogs(hotelId) {
  const { rows } = await query(`SELECT * FROM visitor_logs WHERE hotel_id = $1 ORDER BY checked_in_at DESC LIMIT 200`, [hotelId]);
  return rows;
}
export async function createVisitorLog(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO visitor_logs (hotel_id, visitor_name, id_last4, host_stay_id, host_employee_id, purpose, badge_no)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [hotelId, data.visitorName, data.idLast4 ?? null, data.hostStayId ?? null, data.hostEmployeeId ?? null, data.purpose ?? null, data.badgeNo ?? null]
  );
  await writeAuditLog({ actorId, hotelId, action: 'visitor.checkin', entity: 'visitor_log', entityId: rows[0].id });
  return rows[0];
}
export async function listPermits(hotelId) {
  const { rows } = await query(`SELECT * FROM permits_licenses WHERE hotel_id = $1 ORDER BY expires_on ASC`, [hotelId]);
  return rows;
}
export async function createPermit(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO permits_licenses (hotel_id, permit_type, authority, permit_no, issued_on, expires_on, reminder_days, file_key, owner_id)
     VALUES ($1,$2,$3,$4,$5::date,$6::date,$7,$8,$9) RETURNING *`,
    [hotelId, data.permitType, data.authority ?? null, data.permitNo ?? null, data.issuedOn ?? null, data.expiresOn, data.reminderDays, data.fileKey ?? null, data.ownerId ?? actorId]
  );
  await writeAuditLog({ actorId, hotelId, action: 'permit.create', entity: 'permit_license', entityId: rows[0].id });
  return rows[0];
}
export async function createEmergencyDrill(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO emergency_drills (hotel_id, drill_type, held_on, participants, findings, next_due)
     VALUES ($1,$2,$3::date,$4,$5,$6::date) RETURNING *`,
    [hotelId, data.drillType, data.heldOn, data.participants ?? null, data.findings ?? null, data.nextDue ?? null]
  );
  await writeAuditLog({ actorId, hotelId, action: 'incident.drill', entity: 'emergency_drill', entityId: rows[0].id });
  return rows[0];
}

// ---------- Domain 40: Food Safety / HACCP ----------
export async function listTempPoints(hotelId) {
  const { rows } = await query(`SELECT * FROM temperature_points WHERE hotel_id = $1 ORDER BY name`, [hotelId]);
  return rows;
}
export async function createTempPoint(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO temperature_points (hotel_id, outlet_id, name, point_type, min_c, max_c, check_every_minutes)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [hotelId, data.outletId ?? null, data.name, data.pointType, data.minC, data.maxC, data.checkEveryMinutes]
  );
  await writeAuditLog({ actorId, hotelId, action: 'food_safety.create_point', entity: 'temperature_point', entityId: rows[0].id });
  return rows[0];
}
export async function logTemperature(hotelId, pointId, data, actorId) {
  assertUuid(pointId, 'point id');
  const ptRes = await query(`SELECT * FROM temperature_points WHERE id = $1 AND hotel_id = $2`, [pointId, hotelId]);
  const pt = ptRes.rows[0];
  if (!pt) throw new AppError(404, 'Temperature point not found');
  const inRange = Number(data.readingC) >= Number(pt.min_c) && Number(data.readingC) <= Number(pt.max_c);
  const { rows } = await query(
    `INSERT INTO temperature_logs (point_id, reading_c, source, in_range, recorded_by, corrective_action)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [pointId, data.readingC, data.source, inRange, actorId, data.correctiveAction ?? null]
  );
  await writeAuditLog({ actorId, hotelId, action: 'food_safety.log', entity: 'temperature_log', entityId: rows[0].id, meta: { inRange, readingC: data.readingC } });
  return rows[0];
}
export async function upsertAllergen(data, actorId) {
  const { rows } = await query(
    `INSERT INTO menu_item_allergens (menu_item_id, allergen) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING *`,
    [data.menuItemId, data.allergen]
  );
  await writeAuditLog({ actorId, action: 'food_safety.allergen', entity: 'menu_item_allergen', entityId: data.menuItemId, meta: data });
  return rows[0] || data;
}
export async function createPestVisit(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO pest_control_visits (hotel_id, vendor_id, visited_on, findings, treatment, report_file_key, next_visit)
     VALUES ($1,$2,$3::date,$4,$5,$6,$7::date) RETURNING *`,
    [hotelId, data.vendorId ?? null, data.visitedOn, data.findings ?? null, data.treatment ?? null, data.reportFileKey ?? null, data.nextVisit ?? null]
  );
  await writeAuditLog({ actorId, hotelId, action: 'food_safety.pest_visit', entity: 'pest_control_visit', entityId: rows[0].id });
  return rows[0];
}

// ---------- Domain 41: Quality Audits ----------
export async function listChecklistTemplates() {
  const { rows } = await query(`SELECT * FROM checklist_templates ORDER BY name, version DESC`);
  return rows;
}
export async function createChecklistTemplate(data, actorId) {
  const { rows } = await query(
    `INSERT INTO checklist_templates (name, category, version, definition, pass_score)
     VALUES ($1,$2,$3,$4::jsonb,$5) RETURNING *`,
    [data.name, data.category, data.version, JSON.stringify(data.definition), data.passScore ?? null]
  );
  await writeAuditLog({ actorId, action: 'audit_template.create', entity: 'checklist_template', entityId: rows[0].id });
  return rows[0];
}
export async function listAudits(hotelId) {
  const { rows } = await query(`SELECT * FROM audits WHERE hotel_id = $1 ORDER BY started_at DESC LIMIT 100`, [hotelId]);
  return rows;
}
export async function createAudit(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO audits (hotel_id, template_id, template_version, area, room_id, auditor_id)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [hotelId, data.templateId, data.templateVersion, data.area ?? null, data.roomId ?? null, actorId]
  );
  await writeAuditLog({ actorId, hotelId, action: 'audit.create', entity: 'audit', entityId: rows[0].id });
  return rows[0];
}
export async function submitAuditResponse(hotelId, auditId, data, actorId) {
  assertUuid(auditId, 'audit id');
  const aud = await query(`SELECT id FROM audits WHERE id = $1 AND hotel_id = $2`, [auditId, hotelId]);
  if (!aud.rows[0]) throw new AppError(404, 'Audit not found');
  const { rows } = await query(
    `INSERT INTO audit_responses (audit_id, question_key, answer, score, is_critical_fail, comment, photo_keys)
     VALUES ($1,$2,$3::jsonb,$4,$5,$6,$7)
     ON CONFLICT (audit_id, question_key) DO UPDATE SET answer = EXCLUDED.answer, score = EXCLUDED.score, is_critical_fail = EXCLUDED.is_critical_fail, comment = EXCLUDED.comment
     RETURNING *`,
    [auditId, data.questionKey, JSON.stringify(data.answer ?? null), data.score ?? null, data.isCriticalFail, data.comment ?? null, data.photoKeys]
  );
  await writeAuditLog({ actorId, hotelId, action: 'audit.respond', entity: 'audit_response', entityId: auditId, meta: { questionKey: data.questionKey } });
  return rows[0];
}
export async function submitAudit(hotelId, auditId, actorId) {
  assertUuid(auditId, 'audit id');
  const res = await query(
    `SELECT COALESCE(AVG(score), 0)::numeric(5,2) AS avg_score, BOOL_OR(is_critical_fail) AS crit
     FROM audit_responses WHERE audit_id = $1`,
    [auditId]
  );
  const avg = Number(res.rows[0].avg_score || 0);
  const passed = !res.rows[0].crit && avg >= 70;
  const { rows } = await query(
    `UPDATE audits SET status = 'submitted', score = $1, passed = $2, submitted_at = now()
     WHERE id = $3 AND hotel_id = $4 RETURNING *`,
    [avg, passed, auditId, hotelId]
  );
  if (!rows[0]) throw new AppError(404, 'Audit not found');
  await writeAuditLog({ actorId, hotelId, action: 'audit.submit', entity: 'audit', entityId: auditId, meta: { score: avg, passed } });
  return rows[0];
}

// ---------- Domain 42: Vendor Contracts ----------
export async function listVendorContracts(hotelId) {
  const { rows } = await query(`SELECT * FROM vendor_contracts WHERE hotel_id = $1 OR hotel_id IS NULL ORDER BY end_date ASC`, [hotelId]);
  return rows;
}
export async function createVendorContract(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO vendor_contracts (
       hotel_id, vendor_id, contract_type, title, start_date, end_date, annual_value, currency_code,
       auto_renew, notice_days, sla, file_key, status
     ) VALUES ($1,$2,$3,$4,$5::date,$6::date,$7,$8,$9,$10,$11::jsonb,$12,'draft') RETURNING *`,
    [hotelId, data.vendorId, data.contractType, data.title, data.startDate, data.endDate, data.annualValue ?? null, data.currencyCode ?? null, data.autoRenew, data.noticeDays, data.sla ? JSON.stringify(data.sla) : null, data.fileKey ?? null]
  );
  await writeAuditLog({ actorId, hotelId, action: 'vendor_contract.create', entity: 'vendor_contract', entityId: rows[0].id });
  return rows[0];
}
export async function createVendorReview(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO vendor_reviews (vendor_id, hotel_id, period, scores, overall, comment, reviewed_by)
     VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7) RETURNING *`,
    [data.vendorId, hotelId, data.period, JSON.stringify(data.scores), data.overall, data.comment ?? null, actorId]
  );
  await writeAuditLog({ actorId, hotelId, action: 'vendor_review.create', entity: 'vendor_review', entityId: rows[0].id });
  return rows[0];
}

// ---------- Domain 43: Projects ----------
export async function listProjects(hotelId) {
  const { rows } = await query(`SELECT * FROM projects WHERE hotel_id = $1 ORDER BY start_date DESC NULLS LAST`, [hotelId]);
  return rows;
}
export async function createProject(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO projects (hotel_id, name, project_type, budget, start_date, end_date, manager_id)
     VALUES ($1,$2,$3,$4,$5::date,$6::date,$7) RETURNING *`,
    [hotelId, data.name, data.projectType, round2(data.budget), data.startDate ?? null, data.endDate ?? null, data.managerId ?? actorId]
  );
  await writeAuditLog({ actorId, hotelId, action: 'project.create', entity: 'project', entityId: rows[0].id });
  return rows[0];
}
export async function addProjectCost(hotelId, projectId, data, actorId) {
  assertUuid(projectId, 'project id');
  const proj = await query(`SELECT id FROM projects WHERE id = $1 AND hotel_id = $2`, [projectId, hotelId]);
  if (!proj.rows[0]) throw new AppError(404, 'Project not found');
  const { rows } = await query(
    `INSERT INTO project_costs (project_id, category, vendor_id, description, amount, ap_bill_id, incurred_on)
     VALUES ($1,$2,$3,$4,$5,$6,$7::date) RETURNING *`,
    [projectId, data.category, data.vendorId ?? null, data.description ?? null, round2(data.amount), data.apBillId ?? null, data.incurredOn]
  );
  await writeAuditLog({ actorId, hotelId, action: 'project.add_cost', entity: 'project_cost', entityId: rows[0].id });
  return rows[0];
}

// ---------- Domain 44: Energy & IoT ----------
export async function listMeters(hotelId) {
  const { rows } = await query(`SELECT * FROM meters WHERE hotel_id = $1 ORDER BY name`, [hotelId]);
  return rows;
}
export async function createMeter(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO meters (hotel_id, name, meter_type, location, room_id, unit, multiplier)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [hotelId, data.name, data.meterType, data.location ?? null, data.roomId ?? null, data.unit, data.multiplier]
  );
  await writeAuditLog({ actorId, hotelId, action: 'utility.create_meter', entity: 'meter', entityId: rows[0].id });
  return rows[0];
}
export async function recordMeterReading(hotelId, meterId, data, actorId) {
  assertUuid(meterId, 'meter id');
  const m = await query(`SELECT id FROM meters WHERE id = $1 AND hotel_id = $2`, [meterId, hotelId]);
  if (!m.rows[0]) throw new AppError(404, 'Meter not found');
  const { rows } = await query(
    `INSERT INTO meter_readings (meter_id, reading, read_at, source, is_reset, recorded_by)
     VALUES ($1,$2,COALESCE($3::timestamptz, now()),$4,$5,$6) RETURNING *`,
    [meterId, data.reading, data.readAt ?? null, data.source, data.isReset, actorId]
  );
  await writeAuditLog({ actorId, hotelId, action: 'utility.record', entity: 'meter_reading', entityId: rows[0].id });
  return rows[0];
}
export async function listIotDevices(hotelId) {
  const { rows } = await query(`SELECT * FROM iot_devices WHERE hotel_id = $1 ORDER BY external_id`, [hotelId]);
  return rows;
}
export async function createIotDevice(hotelId, data, actorId) {
  try {
    const { rows } = await query(
      `INSERT INTO iot_devices (hotel_id, room_id, device_type, vendor, external_id) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [hotelId, data.roomId ?? null, data.deviceType, data.vendor ?? null, data.externalId]
    );
    await writeAuditLog({ actorId, hotelId, action: 'iot_device.create', entity: 'iot_device', entityId: rows[0].id });
    return rows[0];
  } catch (err) {
    throw mapPgError(err, 'IoT device');
  }
}
export async function recordDeviceEvent(hotelId, deviceId, data) {
  assertUuid(deviceId, 'device id');
  const dev = await query(`SELECT id FROM iot_devices WHERE id = $1 AND hotel_id = $2`, [deviceId, hotelId]);
  if (!dev.rows[0]) throw new AppError(404, 'IoT device not found');
  const { rows } = await query(
    `INSERT INTO device_events (device_id, occurred_at, event_type, value)
     VALUES ($1, COALESCE($2::timestamptz, now()), $3, $4::jsonb) RETURNING *`,
    [deviceId, data.occurredAt ?? null, data.eventType, JSON.stringify(data.value ?? {})]
  );
  await query(`UPDATE iot_devices SET last_seen_at = now() WHERE id = $1`, [deviceId]);
  return rows[0];
}

// ---------- Domain 45: Privacy Requests ----------
export async function listPrivacyRequests() {
  const { rows } = await query(`SELECT * FROM privacy_requests ORDER BY created_at DESC LIMIT 200`);
  return rows;
}
export async function createPrivacyRequest(data, actorId) {
  const reqNo = `PRV-${new Date().getUTCFullYear()}-${Math.floor(100000 + Math.random() * 900000)}`;
  const { rows } = await query(
    `INSERT INTO privacy_requests (request_no, request_type, subject_type, guest_id, employee_id, contact_email, due_at, handler_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8) RETURNING *`,
    [reqNo, data.requestType, data.subjectType, data.guestId ?? null, data.employeeId ?? null, data.contactEmail ?? null, data.dueAt ?? null, actorId]
  );
  await writeAuditLog({ actorId, action: 'privacy_request.create', entity: 'privacy_request', entityId: rows[0].id });
  return rows[0];
}
export async function completePrivacyRequest(id, outcome, actorId) {
  assertUuid(id, 'privacy request id');
  const { rows } = await query(
    `UPDATE privacy_requests SET status = 'completed', outcome = $1::jsonb, completed_at = now() WHERE id = $2 RETURNING *`,
    [JSON.stringify(outcome ?? {}), id]
  );
  if (!rows[0]) throw new AppError(404, 'Privacy request not found');
  await writeAuditLog({ actorId, action: 'privacy_request.complete', entity: 'privacy_request', entityId: id });
  return rows[0];
}
export async function listRetentionPolicies() {
  const { rows } = await query(`SELECT * FROM retention_policies ORDER BY data_category`);
  return rows;
}
export async function upsertRetentionPolicy(data, actorId) {
  const { rows } = await query(
    `INSERT INTO retention_policies (data_category, retention_days, action, legal_basis)
     VALUES ($1,$2,$3,$4)
     ON CONFLICT (data_category) DO UPDATE SET retention_days = EXCLUDED.retention_days, action = EXCLUDED.action, legal_basis = EXCLUDED.legal_basis
     RETURNING *`,
    [data.dataCategory, data.retentionDays, data.action, data.legalBasis ?? null]
  );
  await writeAuditLog({ actorId, action: 'retention_policy.edit', entity: 'retention_policy', entityId: rows[0].id });
  return rows[0];
}
export async function listDataBreaches() {
  const { rows } = await query(`SELECT * FROM data_breaches ORDER BY discovered_at DESC`);
  return rows;
}
export async function createDataBreach(data, actorId) {
  const { rows } = await query(
    `INSERT INTO data_breaches (discovered_at, description, data_categories, affected_count, severity, containment)
     VALUES ($1::timestamptz,$2,$3,$4,$5,$6) RETURNING *`,
    [data.discoveredAt, data.description, data.dataCategories, data.affectedCount ?? null, data.severity ?? null, data.containment ?? null]
  );
  await writeAuditLog({ actorId, action: 'data_breach.create', entity: 'data_breach', entityId: rows[0].id });
  return rows[0];
}

// ---------- Domain 46: Other Property Types ----------
export async function upsertUnitComponent(hotelId, data, actorId) {
  const check = await query(
    `SELECT id FROM room_types WHERE hotel_id = $1 AND id IN ($2, $3)`,
    [hotelId, data.parentRoomTypeId, data.childRoomTypeId]
  );
  if (check.rowCount < 2) throw new AppError(400, 'Both room types must belong to this hotel');
  const { rows } = await query(
    `INSERT INTO unit_components (parent_room_type_id, child_room_type_id, quantity)
     VALUES ($1,$2,$3)
     ON CONFLICT (parent_room_type_id, child_room_type_id) DO UPDATE SET quantity = EXCLUDED.quantity RETURNING *`,
    [data.parentRoomTypeId, data.childRoomTypeId, data.quantity]
  );
  await writeAuditLog({ actorId, hotelId, action: 'lease.unit_component', entity: 'unit_component', entityId: data.parentRoomTypeId, meta: data });
  return rows[0];
}
export async function listLeases(hotelId) {
  const { rows } = await query(`SELECT * FROM leases WHERE hotel_id = $1 ORDER BY start_date DESC`, [hotelId]);
  return rows;
}
export async function createLease(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO leases (hotel_id, reservation_id, start_date, end_date, monthly_rent, billing_day, security_deposit, terms_file_key)
     VALUES ($1,$2,$3::date,$4::date,$5,$6,$7,$8) RETURNING *`,
    [hotelId, data.reservationId, data.startDate, data.endDate ?? null, round2(data.monthlyRent), data.billingDay, round2(data.securityDeposit), data.termsFileKey ?? null]
  );
  await writeAuditLog({ actorId, hotelId, action: 'lease.create', entity: 'lease', entityId: rows[0].id });
  return rows[0];
}
export async function createRecurringCharge(hotelId, data, actorId) {
  const lease = await query(`SELECT id FROM leases WHERE id = $1 AND hotel_id = $2`, [data.leaseId, hotelId]);
  if (!lease.rows[0]) throw new AppError(404, 'Lease not found');
  const { rows } = await query(
    `INSERT INTO recurring_charges (lease_id, charge_code_id, amount, frequency, next_run_on)
     VALUES ($1,$2,$3,$4,$5::date) RETURNING *`,
    [data.leaseId, data.chargeCodeId, round2(data.amount), data.frequency, data.nextRunOn]
  );
  await writeAuditLog({ actorId, hotelId, action: 'recurring_charge.create', entity: 'recurring_charge', entityId: rows[0].id });
  return rows[0];
}
