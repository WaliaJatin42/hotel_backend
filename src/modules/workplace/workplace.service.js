import { query, tx } from '../../database/db.js';
import { AppError } from '../../common/errors.js';
import { writeAuditLog } from '../../common/audit.js';
import { assertUuid, mapPgError, round2 } from '../../common/crud-helpers.js';

// ---------- Domain 47: HR Extras ----------
export async function listJobOpenings(hotelId) {
  const { rows } = await query(`SELECT * FROM job_openings WHERE hotel_id = $1 ORDER BY id DESC`, [hotelId]);
  return rows;
}
export async function createJobOpening(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO job_openings (hotel_id, designation_id, title, headcount, closes_on) VALUES ($1,$2,$3,$4,$5::date) RETURNING *`,
    [hotelId, data.designationId ?? null, data.title, data.headcount, data.closesOn ?? null]
  );
  await writeAuditLog({ actorId, hotelId, action: 'recruitment.opening_create', entity: 'job_opening', entityId: rows[0].id });
  return rows[0];
}
export async function listCandidates() {
  const { rows } = await query(`SELECT * FROM candidates ORDER BY name LIMIT 200`);
  return rows;
}
export async function createCandidate(data, actorId) {
  const { rows } = await query(
    `INSERT INTO candidates (name, email, phone, source, resume_file_key, consent_at, delete_after)
     VALUES ($1,$2,$3,$4,$5,now(),$6::date) RETURNING *`,
    [data.name, data.email ?? null, data.phone ?? null, data.source ?? null, data.resumeFileKey ?? null, data.deleteAfter ?? null]
  );
  await writeAuditLog({ actorId, action: 'recruitment.candidate_create', entity: 'candidate', entityId: rows[0].id });
  return rows[0];
}
export async function createApplication(data, actorId) {
  try {
    const { rows } = await query(`INSERT INTO applications (opening_id, candidate_id) VALUES ($1,$2) RETURNING *`, [data.openingId, data.candidateId]);
    await writeAuditLog({ actorId, action: 'recruitment.apply', entity: 'application', entityId: rows[0].id });
    return rows[0];
  } catch (err) {
    throw mapPgError(err, 'application');
  }
}
export async function listTrainingCourses() {
  const { rows } = await query(`SELECT * FROM training_courses ORDER BY name`);
  return rows;
}
export async function createTrainingCourse(data, actorId) {
  const { rows } = await query(
    `INSERT INTO training_courses (name, category, validity_months, is_mandatory) VALUES ($1,$2,$3,$4) RETURNING *`,
    [data.name, data.category ?? null, data.validityMonths ?? null, data.isMandatory]
  );
  await writeAuditLog({ actorId, action: 'training.course_create', entity: 'training_course', entityId: rows[0].id });
  return rows[0];
}
export async function createTrainingRecord(data, actorId) {
  const { rows } = await query(
    `INSERT INTO training_records (employee_id, course_id, completed_on, expires_on, certificate_file_key, trainer, score)
     VALUES ($1,$2,$3::date,$4::date,$5,$6,$7) RETURNING *`,
    [data.employeeId, data.courseId, data.completedOn, data.expiresOn ?? null, data.certificateFileKey ?? null, data.trainer ?? null, data.score ?? null]
  );
  await writeAuditLog({ actorId, action: 'training.record_create', entity: 'training_record', entityId: rows[0].id });
  return rows[0];
}
export async function createHrCase(data, actorId) {
  const { rows } = await query(
    `INSERT INTO hr_cases (employee_id, case_type, summary, handler_id) VALUES ($1,$2,$3,$4) RETURNING *`,
    [data.employeeId, data.caseType, data.summary, actorId]
  );
  await writeAuditLog({ actorId, action: 'hr_case.create', entity: 'hr_case', entityId: rows[0].id });
  return rows[0];
}
export async function createEmployeeAsset(data, actorId) {
  const { rows } = await query(
    `INSERT INTO employee_assets (employee_id, item, identifier, issued_on) VALUES ($1,$2,$3,$4::date) RETURNING *`,
    [data.employeeId, data.item, data.identifier ?? null, data.issuedOn]
  );
  await writeAuditLog({ actorId, action: 'onboarding.asset_issue', entity: 'employee_asset', entityId: rows[0].id });
  return rows[0];
}

// ---------- Domain 48: Comms, Tasks & SOPs ----------
export async function listAnnouncements(hotelId) {
  const { rows } = hotelId
    ? await query(`SELECT * FROM announcements WHERE hotel_id = $1 OR hotel_id IS NULL ORDER BY publish_at DESC LIMIT 100`, [hotelId])
    : await query(`SELECT * FROM announcements ORDER BY publish_at DESC LIMIT 100`);
  return rows;
}
export async function createAnnouncement(data, actorId) {
  const { rows } = await query(
    `INSERT INTO announcements (hotel_id, title, body, audience, requires_ack, expires_at, created_by)
     VALUES ($1,$2,$3,$4::jsonb,$5,$6::timestamptz,$7) RETURNING *`,
    [data.hotelId ?? null, data.title, data.body, JSON.stringify(data.audience), data.requiresAck, data.expiresAt ?? null, actorId]
  );
  await writeAuditLog({ actorId, hotelId: data.hotelId ?? null, action: 'announcement.create', entity: 'announcement', entityId: rows[0].id });
  return rows[0];
}
export async function acknowledgeAnnouncement(id, actorId) {
  assertUuid(id, 'announcement id');
  const { rows } = await query(
    `INSERT INTO announcement_reads (announcement_id, user_id, read_at, acknowledged_at)
     VALUES ($1,$2,now(),now())
     ON CONFLICT (announcement_id, user_id) DO UPDATE SET acknowledged_at = now() RETURNING *`,
    [id, actorId]
  );
  return rows[0];
}
export async function listTasks(hotelId) {
  const { rows } = hotelId
    ? await query(`SELECT * FROM tasks WHERE hotel_id = $1 OR hotel_id IS NULL ORDER BY due_at ASC NULLS LAST`, [hotelId])
    : await query(`SELECT * FROM tasks ORDER BY due_at ASC NULLS LAST LIMIT 200`);
  return rows;
}
export async function createTask(data, actorId) {
  const { rows } = await query(
    `INSERT INTO tasks (hotel_id, title, description, assignee_id, due_at, recurrence_rule)
     VALUES ($1,$2,$3,$4,$5::timestamptz,$6) RETURNING *`,
    [data.hotelId ?? null, data.title, data.description ?? null, data.assigneeId ?? actorId, data.dueAt ?? null, data.recurrenceRule ?? null]
  );
  await writeAuditLog({ actorId, hotelId: data.hotelId ?? null, action: 'task.create', entity: 'task', entityId: rows[0].id });
  return rows[0];
}
export async function completeTask(id, actorId) {
  assertUuid(id, 'task id');
  const { rows } = await query(`UPDATE tasks SET status = 'done', done_at = now() WHERE id = $1 RETURNING *`, [id]);
  if (!rows[0]) throw new AppError(404, 'Task not found');
  await writeAuditLog({ actorId, action: 'task.complete', entity: 'task', entityId: id });
  return rows[0];
}
export async function listSops() {
  const { rows } = await query(`SELECT * FROM sop_documents ORDER BY title`);
  return rows;
}
export async function createSop(data, actorId) {
  const { rows } = await query(
    `INSERT INTO sop_documents (hotel_id, title, category, owner_id, current_version) VALUES ($1,$2,$3,$4,0) RETURNING *`,
    [data.hotelId ?? null, data.title, data.category ?? null, actorId]
  );
  await writeAuditLog({ actorId, hotelId: data.hotelId ?? null, action: 'sop.create', entity: 'sop_document', entityId: rows[0].id });
  return rows[0];
}
export async function publishSopVersion(sopId, data, actorId) {
  assertUuid(sopId, 'SOP id');
  const result = await tx(async (client) => {
    const { rows } = await client.query(`UPDATE sop_documents SET current_version = current_version + 1 WHERE id = $1 RETURNING *`, [sopId]);
    if (!rows[0]) throw new AppError(404, 'SOP not found');
    const ver = await client.query(
      `INSERT INTO sop_versions (sop_id, version, body, change_note, requires_reack, published_at, published_by)
       VALUES ($1,$2,$3,$4,$5,now(),$6) RETURNING *`,
      [sopId, rows[0].current_version, data.body, data.changeNote ?? null, data.requiresReack, actorId]
    );
    return ver.rows[0];
  });
  await writeAuditLog({ actorId, action: 'sop.publish', entity: 'sop_version', entityId: sopId, meta: { version: result.version } });
  return result;
}
export async function acknowledgeSop(sopId, version, actorId) {
  assertUuid(sopId, 'SOP id');
  const { rows } = await query(
    `INSERT INTO sop_acknowledgements (sop_id, version, user_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING *`,
    [sopId, Number(version), actorId]
  );
  return rows[0] || { sop_id: sopId, version: Number(version), user_id: actorId };
}

// ---------- Domain 49: Document & Print Templates ----------
export async function listDocumentTemplates(docType) {
  const { rows } = docType
    ? await query(`SELECT * FROM document_templates WHERE doc_type = $1 ORDER BY version DESC`, [docType])
    : await query(`SELECT * FROM document_templates ORDER BY doc_type, version DESC`);
  return rows;
}
export async function createDocumentTemplate(data, actorId) {
  try {
    const { rows } = await query(
      `INSERT INTO document_templates (hotel_id, doc_type, language, format, content, css, version, published_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [data.hotelId ?? null, data.docType, data.language, data.format, data.content, data.css ?? null, data.version, actorId]
    );
    await writeAuditLog({ actorId, hotelId: data.hotelId ?? null, action: 'document_template.create', entity: 'document_template', entityId: rows[0].id });
    return rows[0];
  } catch (err) {
    throw mapPgError(err, 'document template');
  }
}
export async function listPrinters(hotelId) {
  const { rows } = await query(`SELECT * FROM printers WHERE hotel_id = $1 ORDER BY name`, [hotelId]);
  return rows;
}
export async function createPrinter(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO printers (hotel_id, name, printer_type, location, agent_id) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [hotelId, data.name, data.printerType, data.location ?? null, data.agentId ?? null]
  );
  await writeAuditLog({ actorId, hotelId, action: 'printer.create', entity: 'printer', entityId: rows[0].id });
  return rows[0];
}
export async function createPrintJob(hotelId, data, actorId) {
  const pr = await query(`SELECT id FROM printers WHERE id = $1 AND hotel_id = $2`, [data.printerId, hotelId]);
  if (!pr.rows[0]) throw new AppError(404, 'Printer not found');
  const { rows } = await query(
    `INSERT INTO print_jobs (hotel_id, printer_id, doc_type, ref_type, ref_id, copies, requested_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [hotelId, data.printerId, data.docType, data.refType ?? null, data.refId ?? null, data.copies, actorId]
  );
  await writeAuditLog({ actorId, hotelId, action: 'print_job.create', entity: 'print_job', entityId: rows[0].id });
  return rows[0];
}

// ---------- Domain 50: Payment Hardware & Settlements ----------
export async function listTerminals(hotelId) {
  const { rows } = await query(`SELECT * FROM payment_terminals WHERE hotel_id = $1 ORDER BY serial_no`, [hotelId]);
  return rows;
}
export async function createTerminal(hotelId, data, actorId) {
  try {
    const { rows } = await query(
      `INSERT INTO payment_terminals (hotel_id, outlet_id, provider, serial_no, label) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [hotelId, data.outletId ?? null, data.provider, data.serialNo, data.label ?? null]
    );
    await writeAuditLog({ actorId, hotelId, action: 'terminal.create', entity: 'payment_terminal', entityId: rows[0].id });
    return rows[0];
  } catch (err) {
    throw mapPgError(err, 'payment terminal');
  }
}
export async function importSettlementBatch(hotelId, data, actorId) {
  try {
    const result = await tx(async (client) => {
      const { rows } = await client.query(
        `INSERT INTO settlement_batches (hotel_id, provider, provider_batch_id, settled_on, gross, fees, net, status)
         VALUES ($1,$2,$3,$4::date,$5,$6,$7,'imported') RETURNING *`,
        [hotelId, data.provider, data.providerBatchId, data.settledOn, round2(data.gross), round2(data.fees), round2(data.net)]
      );
      const batch = rows[0];
      let matched = 0;
      let unmatched = 0;
      for (const line of data.lines) {
        const payRes = await client.query(
          `SELECT id, amount FROM payments WHERE hotel_id = $1 AND gateway_ref = $2 LIMIT 1`,
          [hotelId, line.providerTxnRef]
        );
        let matchStatus = 'missing_payment';
        let paymentId = null;
        if (payRes.rows[0]) {
          paymentId = payRes.rows[0].id;
          matchStatus = Math.abs(Number(payRes.rows[0].amount) - Number(line.amount)) <= 0.01 ? 'matched' : 'amount_diff';
        }
        if (matchStatus === 'matched') matched++;
        else unmatched++;
        await client.query(
          `INSERT INTO settlement_lines (batch_id, provider_txn_ref, amount, fee, payment_id, match_status)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [batch.id, line.providerTxnRef, round2(line.amount), round2(line.fee), paymentId, matchStatus]
        );
      }
      return { ...batch, matched, unmatched };
    });
    await writeAuditLog({ actorId, hotelId, action: 'settlement.import', entity: 'settlement_batch', entityId: result.id, meta: { matched: result.matched, unmatched: result.unmatched } });
    return result;
  } catch (err) {
    throw mapPgError(err, 'settlement batch');
  }
}
export async function listChargebacks(hotelId) {
  const { rows } = await query(
    `SELECT cb.* FROM chargebacks cb JOIN payments p ON p.id = cb.payment_id WHERE p.hotel_id = $1 ORDER BY cb.respond_by ASC NULLS LAST`,
    [hotelId]
  );
  return rows;
}
export async function createChargeback(hotelId, data, actorId) {
  const p = await query(`SELECT id FROM payments WHERE id = $1 AND hotel_id = $2`, [data.paymentId, hotelId]);
  if (!p.rows[0]) throw new AppError(404, 'Payment not found');
  const { rows } = await query(
    `INSERT INTO chargebacks (payment_id, reason_code, amount, respond_by) VALUES ($1,$2,$3,$4::date) RETURNING *`,
    [data.paymentId, data.reasonCode ?? null, round2(data.amount), data.respondBy ?? null]
  );
  await writeAuditLog({ actorId, hotelId, action: 'chargeback.create', entity: 'chargeback', entityId: rows[0].id });
  return rows[0];
}

// ---------- Domain 51: Downtime Procedures ----------
export async function listDowntimeEvents(hotelId) {
  const { rows } = await query(`SELECT * FROM downtime_events WHERE hotel_id = $1 ORDER BY started_at DESC LIMIT 100`, [hotelId]);
  return rows;
}
export async function declareDowntime(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO downtime_events (hotel_id, scope, started_at, declared_by, notes) VALUES ($1,$2,$3::timestamptz,$4,$5) RETURNING *`,
    [hotelId, data.scope, data.startedAt, actorId, data.notes ?? null]
  );
  await writeAuditLog({ actorId, hotelId, action: 'downtime.declare', entity: 'downtime_event', entityId: rows[0].id, meta: { scope: data.scope } });
  return rows[0];
}
export async function createLateEntry(hotelId, downtimeId, data, actorId) {
  assertUuid(downtimeId, 'downtime id');
  const dt = await query(`SELECT id FROM downtime_events WHERE id = $1 AND hotel_id = $2`, [downtimeId, hotelId]);
  if (!dt.rows[0]) throw new AppError(404, 'Downtime event not found');
  const { rows } = await query(
    `INSERT INTO late_entries (downtime_id, entry_type, occurred_at, payload, paper_ref, entered_by)
     VALUES ($1,$2,$3::timestamptz,$4::jsonb,$5,$6) RETURNING *`,
    [downtimeId, data.entryType, data.occurredAt, JSON.stringify(data.payload), data.paperRef ?? null, actorId]
  );
  await writeAuditLog({ actorId, hotelId, action: 'downtime.late_entry', entity: 'late_entry', entityId: rows[0].id });
  return rows[0];
}
export async function reconcileDowntime(hotelId, downtimeId, actorId) {
  assertUuid(downtimeId, 'downtime id');
  const { rows } = await query(
    `UPDATE downtime_events SET ended_at = COALESCE(ended_at, now()), reconciled_at = now()
     WHERE id = $1 AND hotel_id = $2 RETURNING *`,
    [downtimeId, hotelId]
  );
  if (!rows[0]) throw new AppError(404, 'Downtime event not found');
  await writeAuditLog({ actorId, hotelId, action: 'downtime.reconcile', entity: 'downtime_event', entityId: downtimeId });
  return rows[0];
}

// ---------- Domain 52: Sandbox ----------
export function getSandboxStatus() {
  return {
    environment: process.env.NODE_ENV || 'development',
    sandboxMode: process.env.SANDBOX_MODE === 'true',
  };
}
