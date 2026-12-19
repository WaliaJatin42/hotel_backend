import crypto from 'node:crypto';
import argon2 from 'argon2';
import { query, tx } from '../../database/db.js';
import { encryptSecret } from '../../common/crypto.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';
import { addDays, diffDays, getHotelLocalDate, round2 } from '../../common/dates.js';
import { invalidateUserPermissions } from '../../common/permissions.js';

const EMP_PUBLIC_COLUMNS = `
  id, employee_no, user_id, hotel_id, department_id, designation_id, manager_id,
  first_name, last_name, email, phone, date_of_birth::text AS date_of_birth,
  gender, address, emergency_contact, employment_type,
  join_date::text AS join_date, probation_end::text AS probation_end,
  status, termination_date::text AS termination_date, termination_reason,
  created_at, updated_at
`;

function mapUnique(err, msg) {
  if (err?.code === '23505') throw new AppError(409, msg);
  throw err;
}

async function getEmployeeForUser(executor, userId) {
  const { rows } = await executor.query(
    `SELECT ${EMP_PUBLIC_COLUMNS} FROM employees WHERE user_id = $1`,
    [userId]
  );
  if (rows.length === 0) throw new AppError(404, 'No employee record linked to current user');
  return rows[0];
}

// ==================== DEPARTMENTS & DESIGNATIONS ====================

export async function listDepartments() {
  const { rows } = await query(`SELECT id, name, head_employee_id, is_active FROM departments ORDER BY name`);
  return rows;
}
export async function createDepartment(data, actor) {
  try {
    const { rows } = await query(
      `INSERT INTO departments (name, head_employee_id, is_active) VALUES ($1,$2,$3)
       RETURNING id, name, head_employee_id, is_active`,
      [data.name, data.head_employee_id ?? null, data.is_active]
    );
    await writeAuditLog({ actorId: actor.id, action: 'department.create', entity: 'department', entityId: rows[0].id });
    return rows[0];
  } catch (err) {
    mapUnique(err, 'Department name already exists');
  }
}
export async function updateDepartment(id, data, actor) {
  const { rows: exRows } = await query(`SELECT id, name, head_employee_id, is_active FROM departments WHERE id = $1`, [id]);
  if (!exRows[0]) throw new AppError(404, 'Department not found');
  const ex = exRows[0];
  const { rows } = await query(
    `UPDATE departments SET name = $2, head_employee_id = $3, is_active = $4 WHERE id = $1
     RETURNING id, name, head_employee_id, is_active`,
    [id, data.name ?? ex.name, data.head_employee_id !== undefined ? data.head_employee_id : ex.head_employee_id, data.is_active ?? ex.is_active]
  );
  await writeAuditLog({ actorId: actor.id, action: 'department.update', entity: 'department', entityId: id });
  return rows[0];
}
export async function deleteDepartment(id, actor) {
  const { rowCount } = await query(`DELETE FROM departments WHERE id = $1`, [id]);
  if (rowCount === 0) throw new AppError(404, 'Department not found');
  await writeAuditLog({ actorId: actor.id, action: 'department.delete', entity: 'department', entityId: id });
}

export async function listDesignations() {
  const { rows } = await query(`SELECT id, department_id, title FROM designations ORDER BY title`);
  return rows;
}
export async function createDesignation(data, actor) {
  try {
    const { rows } = await query(
      `INSERT INTO designations (department_id, title) VALUES ($1,$2) RETURNING id, department_id, title`,
      [data.department_id ?? null, data.title]
    );
    await writeAuditLog({ actorId: actor.id, action: 'designation.create', entity: 'designation', entityId: rows[0].id });
    return rows[0];
  } catch (err) {
    mapUnique(err, 'Designation already exists in this department');
  }
}
export async function updateDesignation(id, data, actor) {
  const { rows: exRows } = await query(`SELECT id, department_id, title FROM designations WHERE id = $1`, [id]);
  if (!exRows[0]) throw new AppError(404, 'Designation not found');
  const ex = exRows[0];
  const { rows } = await query(
    `UPDATE designations SET department_id = $2, title = $3 WHERE id = $1 RETURNING id, department_id, title`,
    [id, data.department_id !== undefined ? data.department_id : ex.department_id, data.title ?? ex.title]
  );
  await writeAuditLog({ actorId: actor.id, action: 'designation.update', entity: 'designation', entityId: id });
  return rows[0];
}
export async function deleteDesignation(id, actor) {
  const { rowCount } = await query(`DELETE FROM designations WHERE id = $1`, [id]);
  if (rowCount === 0) throw new AppError(404, 'Designation not found');
  await writeAuditLog({ actorId: actor.id, action: 'designation.delete', entity: 'designation', entityId: id });
}

// ==================== EMPLOYEES ====================

export async function listEmployees({ hotelId, departmentId, status } = {}) {
  const conditions = [];
  const params = [];
  if (hotelId) {
    params.push(hotelId);
    conditions.push(`hotel_id = $${params.length}`);
  }
  if (departmentId) {
    params.push(departmentId);
    conditions.push(`department_id = $${params.length}`);
  }
  if (status) {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const { rows } = await query(`SELECT ${EMP_PUBLIC_COLUMNS} FROM employees ${where} ORDER BY employee_no ASC`, params);
  return rows;
}

export async function getEmployeeById(id) {
  const { rows } = await query(`SELECT ${EMP_PUBLIC_COLUMNS} FROM employees WHERE id = $1`, [id]);
  if (rows.length === 0) throw new AppError(404, 'Employee not found');
  const { rows: assignments } = await query(
    `SELECT id, employee_id, hotel_id, department_id, designation_id,
            from_date::text AS from_date, to_date::text AS to_date, reason
     FROM employee_assignments WHERE employee_id = $1 ORDER BY from_date DESC`,
    [id]
  );
  return { ...rows[0], assignments };
}

export async function createEmployee(data, actor) {
  const empNo = data.employee_no ?? `EMP-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const bankEnc = data.bank_details ? encryptSecret(JSON.stringify(data.bank_details)) : null;

  let emp;
  try {
    emp = await tx(async (client) => {
      const { rows } = await client.query(
        `INSERT INTO employees (
           employee_no, user_id, hotel_id, department_id, designation_id, manager_id,
           first_name, last_name, email, phone, date_of_birth, gender, address,
           emergency_contact, employment_type, join_date, probation_end, status, bank_details_encrypted
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::date,$12,$13,$14::jsonb,$15,$16::date,$17::date,'active',$18)
         RETURNING ${EMP_PUBLIC_COLUMNS}`,
        [
          empNo,
          data.user_id ?? null,
          data.hotel_id,
          data.department_id ?? null,
          data.designation_id ?? null,
          data.manager_id ?? null,
          data.first_name,
          data.last_name ?? null,
          data.email ?? null,
          data.phone ?? null,
          data.date_of_birth ?? null,
          data.gender ?? null,
          data.address ?? null,
          data.emergency_contact ? JSON.stringify(data.emergency_contact) : null,
          data.employment_type,
          data.join_date,
          data.probation_end ?? null,
          bankEnc,
        ]
      );
      await client.query(
        `INSERT INTO employee_assignments (employee_id, hotel_id, department_id, designation_id, from_date, reason)
         VALUES ($1,$2,$3,$4,$5::date,'Initial hire')`,
        [rows[0].id, data.hotel_id, data.department_id ?? null, data.designation_id ?? null, data.join_date]
      );
      return rows[0];
    });
  } catch (err) {
    mapUnique(err, 'Employee number or linked user already exists');
  }
  await writeAuditLog({ actorId: actor.id, action: 'employee.create', entity: 'employee', entityId: emp.id, hotelId: emp.hotel_id, meta: { employee_no: emp.employee_no } });
  return emp;
}

export async function updateEmployee(id, data, actor) {
  const ex = await getEmployeeById(id);
  const bankEnc = data.bank_details ? encryptSecret(JSON.stringify(data.bank_details)) : null;
  const { rows } = await query(
    `UPDATE employees
     SET first_name = $2, last_name = $3, email = $4, phone = $5,
         department_id = $6, designation_id = $7, manager_id = $8,
         address = $9, employment_type = $10,
         bank_details_encrypted = COALESCE($11, bank_details_encrypted),
         updated_at = NOW()
     WHERE id = $1
     RETURNING ${EMP_PUBLIC_COLUMNS}`,
    [
      id,
      data.first_name ?? ex.first_name,
      data.last_name !== undefined ? data.last_name : ex.last_name,
      data.email !== undefined ? data.email : ex.email,
      data.phone !== undefined ? data.phone : ex.phone,
      data.department_id !== undefined ? data.department_id : ex.department_id,
      data.designation_id !== undefined ? data.designation_id : ex.designation_id,
      data.manager_id !== undefined ? data.manager_id : ex.manager_id,
      data.address !== undefined ? data.address : ex.address,
      data.employment_type ?? ex.employment_type,
      bankEnc,
    ]
  );
  await writeAuditLog({ actorId: actor.id, action: 'employee.update', entity: 'employee', entityId: id, hotelId: ex.hotel_id, meta: { updatedFields: Object.keys(data).filter((k) => k !== 'bank_details') } });
  return rows[0];
}

export async function createUserForEmployee(employeeId, { email, password, role_ids }, actor) {
  const result = await tx(async (client) => {
    const { rows: empRows } = await client.query(
      `SELECT id, hotel_id, user_id, first_name, last_name FROM employees WHERE id = $1 FOR UPDATE`,
      [employeeId]
    );
    const emp = empRows[0];
    if (!emp) throw new AppError(404, 'Employee not found');
    if (emp.user_id) throw new AppError(409, 'Employee already has a linked user account');

    const tempPassword = password ?? crypto.randomBytes(18).toString('base64url');
    const hash = await argon2.hash(tempPassword);
    const name = [emp.first_name, emp.last_name].filter(Boolean).join(' ');
    const { rows: uRows } = await client.query(
      `INSERT INTO users (email, password_hash, name, is_super_admin, is_active)
       VALUES ($1,$2,$3,FALSE,TRUE)
       RETURNING id, email, name, is_active`,
      [email.toLowerCase(), hash, name]
    );
    const user = uRows[0];

    await client.query(`UPDATE employees SET user_id = $2, updated_at = NOW() WHERE id = $1`, [employeeId, user.id]);

    for (const roleId of role_ids) {
      await client.query(
        `INSERT INTO user_roles (user_id, role_id, hotel_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
        [user.id, roleId, emp.hotel_id]
      );
    }
    return { user, hotel_id: emp.hotel_id };
  });

  await writeAuditLog({ actorId: actor.id, action: 'employee.create_user', entity: 'employee', entityId: employeeId, hotelId: result.hotel_id, meta: { user_id: result.user.id } });
  return result.user;
}

export async function transferEmployee(employeeId, data, actor) {
  const updated = await tx(async (client) => {
    const { rows: empRows } = await client.query(
      `SELECT id, hotel_id, user_id, status FROM employees WHERE id = $1 FOR UPDATE`,
      [employeeId]
    );
    const emp = empRows[0];
    if (!emp) throw new AppError(404, 'Employee not found');
    if (emp.status === 'terminated') throw new AppError(409, 'Cannot transfer a terminated employee');

    await client.query(
      `UPDATE employee_assignments SET to_date = ($2::date - INTERVAL '1 day')::date
       WHERE employee_id = $1 AND to_date IS NULL`,
      [employeeId, data.effective_date]
    );
    await client.query(
      `INSERT INTO employee_assignments (employee_id, hotel_id, department_id, designation_id, from_date, reason)
       VALUES ($1,$2,$3,$4,$5::date,$6)`,
      [employeeId, data.to_hotel_id, data.department_id ?? null, data.designation_id ?? null, data.effective_date, data.reason ?? 'Transfer']
    );
    const { rows } = await client.query(
      `UPDATE employees
       SET hotel_id = $2, department_id = $3, designation_id = $4, updated_at = NOW()
       WHERE id = $1
       RETURNING ${EMP_PUBLIC_COLUMNS}`,
      [employeeId, data.to_hotel_id, data.department_id ?? null, data.designation_id ?? null]
    );

    if (emp.user_id) {
      await client.query(
        `UPDATE user_roles SET hotel_id = $2 WHERE user_id = $1 AND hotel_id = $3`,
        [emp.user_id, data.to_hotel_id, emp.hotel_id]
      );
      invalidateUserPermissions(emp.user_id);
    }
    return rows[0];
  });

  await writeAuditLog({ actorId: actor.id, action: 'employee.transfer', entity: 'employee', entityId: employeeId, hotelId: data.to_hotel_id, meta: { effective_date: data.effective_date } });
  return updated;
}

/**
 * Terminates employee, deactivates login, revokes all refresh tokens, and unassigns open tasks in ONE transaction.
 */
export async function terminateEmployee(employeeId, { termination_date, reason }, actor) {
  const result = await tx(async (client) => {
    const { rows: empRows } = await client.query(
      `SELECT id, hotel_id, user_id, status FROM employees WHERE id = $1 FOR UPDATE`,
      [employeeId]
    );
    const emp = empRows[0];
    if (!emp) throw new AppError(404, 'Employee not found');
    if (emp.status === 'terminated') throw new AppError(409, 'Employee is already terminated');

    const { rows: updated } = await client.query(
      `UPDATE employees
       SET status = 'terminated', termination_date = $2::date, termination_reason = $3, updated_at = NOW()
       WHERE id = $1
       RETURNING ${EMP_PUBLIC_COLUMNS}`,
      [employeeId, termination_date, reason]
    );

    await client.query(
      `UPDATE employee_assignments SET to_date = $2::date WHERE employee_id = $1 AND to_date IS NULL`,
      [employeeId, termination_date]
    );

    let revokedSessions = 0;
    if (emp.user_id) {
      await client.query(`UPDATE users SET is_active = FALSE, updated_at = NOW() WHERE id = $1`, [emp.user_id]);
      const tokRes = await client.query(
        `UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`,
        [emp.user_id]
      );
      revokedSessions = tokRes.rowCount;
      await client.query(
        `UPDATE hk_tasks SET assigned_to = NULL, status = 'pending'
         WHERE assigned_to = $1 AND status IN ('pending','assigned')`,
        [emp.user_id]
      );
      await client.query(
        `UPDATE work_orders SET assigned_to = NULL, status = 'open'
         WHERE assigned_to = $1 AND status = 'assigned'`,
        [emp.user_id]
      );
      invalidateUserPermissions(emp.user_id);
    }

    return { employee: updated[0], user_deactivated: Boolean(emp.user_id), revoked_sessions: revokedSessions };
  });

  await writeAuditLog({ actorId: actor.id, action: 'employee.terminate', entity: 'employee', entityId: employeeId, hotelId: result.employee.hotel_id, meta: { reason, revoked_sessions: result.revoked_sessions } });
  return result;
}

export async function listEmployeeDocuments(employeeId) {
  const { rows } = await query(
    `SELECT id, employee_id, doc_type, file_key, expiry_date::text AS expiry_date, uploaded_by, created_at
     FROM employee_documents WHERE employee_id = $1 ORDER BY created_at DESC`,
    [employeeId]
  );
  return rows;
}
export async function addEmployeeDocument(employeeId, data, actor) {
  const { rows } = await query(
    `INSERT INTO employee_documents (employee_id, doc_type, file_key, expiry_date, uploaded_by)
     VALUES ($1,$2,$3,$4::date,$5)
     RETURNING id, employee_id, doc_type, file_key, expiry_date::text AS expiry_date, uploaded_by, created_at`,
    [employeeId, data.doc_type, data.file_key, data.expiry_date ?? null, actor.id]
  );
  return rows[0];
}
export async function deleteEmployeeDocument(employeeId, docId) {
  const { rowCount } = await query(
    `DELETE FROM employee_documents WHERE id = $1 AND employee_id = $2`, [docId, employeeId]
  );
  if (rowCount === 0) throw new AppError(404, 'Document not found');
}

// ==================== SHIFTS & ROSTER ====================

export async function listShiftTemplates(hotelId) {
  const { rows } = await query(
    `SELECT id, hotel_id, name, start_time::text AS start_time, end_time::text AS end_time,
            crosses_midnight, break_minutes
     FROM shift_templates WHERE hotel_id = $1 ORDER BY name`,
    [hotelId]
  );
  return rows;
}
export async function createShiftTemplate(hotelId, data, actor) {
  try {
    const { rows } = await query(
      `INSERT INTO shift_templates (hotel_id, name, start_time, end_time, crosses_midnight, break_minutes)
       VALUES ($1,$2,$3::time,$4::time,$5,$6)
       RETURNING id, hotel_id, name, start_time::text AS start_time, end_time::text AS end_time, crosses_midnight, break_minutes`,
      [hotelId, data.name, data.start_time, data.end_time, data.crosses_midnight, data.break_minutes]
    );
    await writeAuditLog({ actorId: actor.id, action: 'shift_template.create', entity: 'shift_template', entityId: rows[0].id, hotelId });
    return rows[0];
  } catch (err) {
    mapUnique(err, 'Shift template name already exists for this hotel');
  }
}

export async function getRoster(hotelId, { from, to }) {
  const { rows } = await query(
    `SELECT id, employee_id, hotel_id, work_date::text AS work_date, shift_id, entry_type, published
     FROM roster_entries
     WHERE hotel_id = $1 AND work_date BETWEEN $2::date AND $3::date
     ORDER BY work_date ASC, employee_id ASC`,
    [hotelId, from, to]
  );
  return rows;
}

export async function createRosterEntries(hotelId, entries, actor) {
  const created = [];
  try {
    await tx(async (client) => {
      for (const e of entries) {
        const { rows } = await client.query(
          `INSERT INTO roster_entries (employee_id, hotel_id, work_date, shift_id, entry_type, published)
           VALUES ($1,$2,$3::date,$4,$5,FALSE)
           RETURNING id, employee_id, hotel_id, work_date::text AS work_date, shift_id, entry_type, published`,
          [e.employee_id, hotelId, e.work_date, e.shift_id ?? null, e.entry_type]
        );
        created.push(rows[0]);
      }
    });
  } catch (err) {
    mapUnique(err, 'Employee already has a roster entry on that date');
  }
  await writeAuditLog({ actorId: actor.id, action: 'roster.update', entity: 'hotel', entityId: hotelId, hotelId, meta: { count: created.length } });
  return created;
}

export async function publishRoster(hotelId, { from, to }, actor) {
  const { rowCount } = await query(
    `UPDATE roster_entries SET published = TRUE
     WHERE hotel_id = $1 AND work_date BETWEEN $2::date AND $3::date`,
    [hotelId, from, to]
  );
  await writeAuditLog({ actorId: actor.id, action: 'roster.publish', entity: 'hotel', entityId: hotelId, hotelId, meta: { from, to, count: rowCount } });
  return { published_count: rowCount };
}

// ==================== ATTENDANCE ====================

export async function recordClockEvent(userId, eventType, data) {
  const emp = await getEmployeeForUser({ query }, userId);
  if (emp.status === 'terminated') {
    throw new AppError(403, 'Terminated employees cannot clock in or out');
  }
  const { rows: hRows } = await query(`SELECT timezone FROM hotels WHERE id = $1`, [emp.hotel_id]);
  const workDate = getHotelLocalDate(hRows[0]?.timezone || 'Asia/Kolkata');

  return tx(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO attendance_events (employee_id, hotel_id, event_type, source, latitude, longitude, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       RETURNING id, employee_id, hotel_id, event_type, occurred_at, source`,
      [emp.id, emp.hotel_id, eventType, data.source, data.latitude ?? null, data.longitude ?? null, userId]
    );

    if (eventType === 'clock_in') {
      await client.query(
        `INSERT INTO attendance_days (employee_id, work_date, hotel_id, first_in, status)
         VALUES ($1,$2::date,$3,$4,'present')
         ON CONFLICT (employee_id, work_date) DO UPDATE SET
           first_in = COALESCE(attendance_days.first_in, EXCLUDED.first_in)`,
        [emp.id, workDate, emp.hotel_id, rows[0].occurred_at]
      );
    } else {
      await client.query(
        `INSERT INTO attendance_days (employee_id, work_date, hotel_id, last_out, status)
         VALUES ($1,$2::date,$3,$4,'present')
         ON CONFLICT (employee_id, work_date) DO UPDATE SET
           last_out = EXCLUDED.last_out,
           worked_minutes = CASE WHEN attendance_days.first_in IS NOT NULL
             THEN GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (EXCLUDED.last_out - attendance_days.first_in)) / 60))::int
             ELSE attendance_days.worked_minutes END`,
        [emp.id, workDate, emp.hotel_id, rows[0].occurred_at]
      );
    }
    return rows[0];
  });
}

export async function listAttendance(hotelId, { from, to }) {
  const { rows } = await query(
    `SELECT employee_id, work_date::text AS work_date, hotel_id, first_in, last_out,
            worked_minutes, overtime_minutes, late_minutes, status, corrected, approved_by
     FROM attendance_days
     WHERE hotel_id = $1 AND work_date BETWEEN $2::date AND $3::date
     ORDER BY work_date DESC, employee_id ASC`,
    [hotelId, from, to]
  );
  return rows;
}

export async function correctAttendance(hotelId, employeeId, date, data, actor) {
  const { rows: empRows } = await query(`SELECT user_id FROM employees WHERE id = $1 AND hotel_id = $2`, [employeeId, hotelId]);
  if (empRows.length === 0) throw new AppError(404, 'Employee not found in this hotel');
  if (empRows[0].user_id === actor.id) {
    throw new AppError(403, 'Employees cannot approve or correct their own attendance');
  }

  const { rows } = await query(
    `INSERT INTO attendance_days (
       employee_id, work_date, hotel_id, status, worked_minutes, overtime_minutes, late_minutes, corrected, approved_by
     )
     VALUES ($1,$2::date,$3,COALESCE($4,'present'),COALESCE($5,0),COALESCE($6,0),COALESCE($7,0),TRUE,$8)
     ON CONFLICT (employee_id, work_date) DO UPDATE SET
       status = COALESCE($4, attendance_days.status),
       worked_minutes = COALESCE($5, attendance_days.worked_minutes),
       overtime_minutes = COALESCE($6, attendance_days.overtime_minutes),
       late_minutes = COALESCE($7, attendance_days.late_minutes),
       corrected = TRUE,
       approved_by = $8
     RETURNING employee_id, work_date::text AS work_date, status, worked_minutes, overtime_minutes, late_minutes, corrected, approved_by`,
    [employeeId, date, hotelId, data.status ?? null, data.worked_minutes ?? null, data.overtime_minutes ?? null, data.late_minutes ?? null, actor.id]
  );
  await writeAuditLog({ actorId: actor.id, action: 'attendance.correct', entity: 'employee', entityId: employeeId, hotelId, meta: { date, reason: data.reason } });
  return rows[0];
}

// ==================== LEAVE ====================

export async function listLeaveTypes() {
  const { rows } = await query(
    `SELECT id, code, name, is_paid, annual_quota, carry_forward_max, requires_document FROM leave_types ORDER BY code`
  );
  return rows;
}
export async function createLeaveType(data, actor) {
  try {
    const { rows } = await query(
      `INSERT INTO leave_types (code, name, is_paid, annual_quota, carry_forward_max, requires_document)
       VALUES ($1,$2,$3,$4,$5,$6)
       RETURNING id, code, name, is_paid, annual_quota, carry_forward_max, requires_document`,
      [data.code, data.name, data.is_paid, data.annual_quota, data.carry_forward_max, data.requires_document]
    );
    await writeAuditLog({ actorId: actor.id, action: 'leave_type.create', entity: 'leave_type', entityId: rows[0].id });
    return rows[0];
  } catch (err) {
    mapUnique(err, 'Leave type code already exists');
  }
}

export async function getMyLeaveBalances(userId) {
  const emp = await getEmployeeForUser({ query }, userId);
  const year = new Date().getUTCFullYear();
  const { rows } = await query(
    `SELECT lb.employee_id, lb.leave_type_id, lt.code, lt.name, lb.year,
            lb.entitled, lb.used, lb.pending,
            (lb.entitled - lb.used - lb.pending)::numeric(5,1) AS available
     FROM leave_balances lb
     JOIN leave_types lt ON lt.id = lb.leave_type_id
     WHERE lb.employee_id = $1 AND lb.year = $2
     ORDER BY lt.code`,
    [emp.id, year]
  );
  return rows;
}

export async function createLeaveRequest(userId, data) {
  const emp = await getEmployeeForUser({ query }, userId);
  if (emp.status === 'terminated') throw new AppError(403, 'Terminated employees cannot request leave');
  const year = Number(data.from_date.slice(0, 4));

  try {
    return await tx(async (client) => {
      const { rows: ltRows } = await client.query(
        `SELECT id, is_paid, annual_quota FROM leave_types WHERE id = $1`, [data.leave_type_id]
      );
      const lt = ltRows[0];
      if (!lt) throw new AppError(400, 'Leave type not found');

      await client.query(
        `INSERT INTO leave_balances (employee_id, leave_type_id, year, entitled, used, pending)
         VALUES ($1,$2,$3,$4,0,0) ON CONFLICT DO NOTHING`,
        [emp.id, lt.id, year, Number(lt.annual_quota)]
      );
      const { rows: balRows } = await client.query(
        `SELECT entitled, used, pending FROM leave_balances
         WHERE employee_id = $1 AND leave_type_id = $2 AND year = $3 FOR UPDATE`,
        [emp.id, lt.id, year]
      );
      const avail = Number(balRows[0].entitled) - Number(balRows[0].used) - Number(balRows[0].pending);
      if (lt.is_paid && data.days > avail) {
        throw new AppError(409, `Insufficient leave balance (available=${avail}, requested=${data.days})`);
      }

      const { rows } = await client.query(
        `INSERT INTO leave_requests (employee_id, leave_type_id, from_date, to_date, days, reason, status)
         VALUES ($1,$2,$3::date,$4::date,$5,$6,'pending')
         RETURNING id, employee_id, leave_type_id, from_date::text AS from_date, to_date::text AS to_date, days, reason, status, created_at`,
        [emp.id, lt.id, data.from_date, data.to_date, data.days, data.reason ?? null]
      );
      await client.query(
        `UPDATE leave_balances SET pending = pending + $4
         WHERE employee_id = $1 AND leave_type_id = $2 AND year = $3`,
        [emp.id, lt.id, year, data.days]
      );
      return rows[0];
    });
  } catch (err) {
    if (err?.code === '23P01') {
      throw new AppError(409, 'Leave request overlaps with an existing pending or approved request');
    }
    throw err;
  }
}

export async function listLeaveRequests(hotelId, { status } = {}) {
  const conditions = ['e.hotel_id = $1'];
  const params = [hotelId];
  if (status) {
    params.push(status);
    conditions.push(`lr.status = $${params.length}`);
  }
  const { rows } = await query(
    `SELECT lr.id, lr.employee_id, e.first_name, e.last_name, lr.leave_type_id,
            lr.from_date::text AS from_date, lr.to_date::text AS to_date,
            lr.days, lr.reason, lr.status, lr.decided_by, lr.decided_at, lr.decision_note
     FROM leave_requests lr
     JOIN employees e ON e.id = lr.employee_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY lr.created_at DESC`,
    params
  );
  return rows;
}

export async function decideLeaveRequest(hotelId, requestId, { decision, note }, actor) {
  const updated = await tx(async (client) => {
    const { rows } = await client.query(
      `SELECT lr.id, lr.employee_id, lr.leave_type_id, lr.from_date::text AS from_date,
              lr.to_date::text AS to_date, lr.days, lr.status, e.user_id, e.hotel_id
       FROM leave_requests lr
       JOIN employees e ON e.id = lr.employee_id
       WHERE lr.id = $1 AND e.hotel_id = $2
       FOR UPDATE OF lr`,
      [requestId, hotelId]
    );
    const reqRow = rows[0];
    if (!reqRow) throw new AppError(404, 'Leave request not found');
    if (reqRow.status !== 'pending') throw new AppError(409, `Leave request is already ${reqRow.status}`);
    if (reqRow.user_id && reqRow.user_id === actor.id) {
      throw new AppError(403, 'Employees cannot approve or reject their own leave request');
    }

    const year = Number(reqRow.from_date.slice(0, 4));
    if (decision === 'approved') {
      await client.query(
        `UPDATE leave_balances SET pending = GREATEST(0, pending - $4), used = used + $4
         WHERE employee_id = $1 AND leave_type_id = $2 AND year = $3`,
        [reqRow.employee_id, reqRow.leave_type_id, year, reqRow.days]
      );
      // Mark roster entries as leave
      let cursor = reqRow.from_date;
      while (cursor <= reqRow.to_date) {
        await client.query(
          `INSERT INTO roster_entries (employee_id, hotel_id, work_date, entry_type, published)
           VALUES ($1,$2,$3::date,'leave',TRUE)
           ON CONFLICT (employee_id, work_date) DO UPDATE SET entry_type = 'leave', shift_id = NULL`,
          [reqRow.employee_id, hotelId, cursor]
        );
        cursor = addDays(cursor, 1);
      }
    } else {
      await client.query(
        `UPDATE leave_balances SET pending = GREATEST(0, pending - $4)
         WHERE employee_id = $1 AND leave_type_id = $2 AND year = $3`,
        [reqRow.employee_id, reqRow.leave_type_id, year, reqRow.days]
      );
    }

    const { rows: done } = await client.query(
      `UPDATE leave_requests
       SET status = $2, decided_by = $3, decided_at = NOW(), decision_note = $4
       WHERE id = $1
       RETURNING id, employee_id, status, decided_by, decided_at, decision_note`,
      [requestId, decision, actor.id, note ?? null]
    );
    return done[0];
  });

  await writeAuditLog({ actorId: actor.id, action: `leave_request.${decision}`, entity: 'leave_request', entityId: requestId, hotelId });
  return updated;
}

// ==================== SALARY & PAYROLL ====================

export async function getEmployeeSalary(employeeId, actor) {
  const { rows } = await query(
    `SELECT id, employee_id, effective_from::text AS effective_from, currency_code,
            pay_basis, base_amount, components, created_by
     FROM salary_structures
     WHERE employee_id = $1
     ORDER BY effective_from DESC`,
    [employeeId]
  );
  await writeAuditLog({ actorId: actor.id, action: 'salary.view', entity: 'employee', entityId: employeeId });
  return rows;
}

export async function upsertEmployeeSalary(employeeId, data, actor) {
  const { rows } = await query(
    `INSERT INTO salary_structures (
       employee_id, effective_from, currency_code, pay_basis, base_amount, components, created_by
     )
     VALUES ($1,$2::date,$3,$4,$5,$6::jsonb,$7)
     ON CONFLICT (employee_id, effective_from) DO UPDATE SET
       currency_code = EXCLUDED.currency_code,
       pay_basis = EXCLUDED.pay_basis,
       base_amount = EXCLUDED.base_amount,
       components = EXCLUDED.components
     RETURNING id, employee_id, effective_from::text AS effective_from, currency_code, pay_basis, base_amount, components`,
    [employeeId, data.effective_from, data.currency_code, data.pay_basis, round2(data.base_amount), JSON.stringify(data.components), actor.id]
  );
  await writeAuditLog({ actorId: actor.id, action: 'salary.upsert', entity: 'employee', entityId: employeeId, meta: { effective_from: data.effective_from } });
  return rows[0];
}

export async function createPayrollRun(hotelId, { period }, actor) {
  try {
    const { rows } = await query(
      `INSERT INTO payroll_runs (hotel_id, period, status, created_by)
       VALUES ($1,$2,'draft',$3)
       RETURNING id, hotel_id, period, status, total_gross, total_net, created_by, approved_by, approved_at, created_at`,
      [hotelId, period, actor.id]
    );
    await writeAuditLog({ actorId: actor.id, action: 'payroll_run.create', entity: 'payroll_run', entityId: rows[0].id, hotelId, meta: { period } });
    return rows[0];
  } catch (err) {
    mapUnique(err, `Payroll run already exists for period ${period}`);
  }
}

export async function calculatePayrollRun(hotelId, runId, actor) {
  const result = await tx(async (client) => {
    const { rows: runRows } = await client.query(
      `SELECT id, period, status FROM payroll_runs WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [runId, hotelId]
    );
    const run = runRows[0];
    if (!run) throw new AppError(404, 'Payroll run not found');
    if (run.status === 'approved' || run.status === 'paid') {
      throw new AppError(409, `Payroll run is ${run.status} and payslips are immutable`);
    }

    const [y, m] = run.period.split('-').map(Number);
    const periodEnd = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);

    await client.query(`DELETE FROM payslips WHERE run_id = $1`, [runId]);

    const { rows: emps } = await client.query(
      `SELECT id FROM employees WHERE hotel_id = $1 AND status IN ('active','on_leave')`,
      [hotelId]
    );

    let totalGross = 0;
    let totalNet = 0;
    let slipCount = 0;

    for (const emp of emps) {
      const { rows: salRows } = await client.query(
        `SELECT base_amount, components FROM salary_structures
         WHERE employee_id = $1 AND effective_from <= $2::date
         ORDER BY effective_from DESC LIMIT 1`,
        [emp.id, periodEnd]
      );
      if (salRows.length === 0) continue;

      const base = round2(Number(salRows[0].base_amount));
      const comps = Array.isArray(salRows[0].components) ? salRows[0].components : [];
      const earnings = [{ name: 'Basic', amount: base }];
      const deductions = [];
      let gross = base;
      let dedTotal = 0;

      for (const c of comps) {
        const amt = c.mode === 'percent' ? round2(base * (Number(c.value) / 100)) : round2(Number(c.value));
        if (c.type === 'earning') {
          earnings.push({ name: c.name, amount: amt });
          gross = round2(gross + amt);
        } else {
          deductions.push({ name: c.name, amount: amt });
          dedTotal = round2(dedTotal + amt);
        }
      }
      const net = round2(Math.max(0, gross - dedTotal));

      await client.query(
        `INSERT INTO payslips (run_id, employee_id, earnings, deductions, gross, net, worked_days)
         VALUES ($1,$2,$3::jsonb,$4::jsonb,$5,$6,30)`,
        [runId, emp.id, JSON.stringify(earnings), JSON.stringify(deductions), gross, net]
      );
      totalGross = round2(totalGross + gross);
      totalNet = round2(totalNet + net);
      slipCount += 1;
    }

    const { rows: updated } = await client.query(
      `UPDATE payroll_runs SET status = 'calculated', total_gross = $2, total_net = $3
       WHERE id = $1
       RETURNING id, hotel_id, period, status, total_gross, total_net`,
      [runId, totalGross, totalNet]
    );
    return { ...updated[0], payslip_count: slipCount };
  });

  await writeAuditLog({ actorId: actor.id, action: 'payroll_run.calculate', entity: 'payroll_run', entityId: runId, hotelId, meta: { payslip_count: result.payslip_count } });
  return result;
}

export async function approvePayrollRun(hotelId, runId, actor) {
  const { rows: runRows } = await query(
    `SELECT id, status, created_by FROM payroll_runs WHERE id = $1 AND hotel_id = $2`,
    [runId, hotelId]
  );
  const run = runRows[0];
  if (!run) throw new AppError(404, 'Payroll run not found');
  if (run.status !== 'calculated') throw new AppError(409, 'Only calculated payroll runs can be approved');
  if (run.created_by === actor.id) {
    throw new AppError(403, 'Payroll run approver must be different from creator');
  }

  const { rows } = await query(
    `UPDATE payroll_runs SET status = 'approved', approved_by = $3, approved_at = NOW()
     WHERE id = $1 AND hotel_id = $2
     RETURNING id, hotel_id, period, status, total_gross, total_net, approved_by, approved_at`,
    [runId, hotelId, actor.id]
  );
  await writeAuditLog({ actorId: actor.id, action: 'payroll_run.approve', entity: 'payroll_run', entityId: runId, hotelId });
  return rows[0];
}

export async function listRunPayslips(hotelId, runId) {
  const { rows } = await query(
    `SELECT p.id, p.run_id, p.employee_id, e.employee_no, e.first_name, e.last_name,
            p.earnings, p.deductions, p.gross, p.net, p.worked_days
     FROM payslips p
     JOIN payroll_runs r ON r.id = p.run_id
     JOIN employees e ON e.id = p.employee_id
     WHERE p.run_id = $1 AND r.hotel_id = $2
     ORDER BY e.employee_no`,
    [runId, hotelId]
  );
  return rows;
}

export async function getMyPayslips(userId) {
  const emp = await getEmployeeForUser({ query }, userId);
  const { rows } = await query(
    `SELECT p.id, p.run_id, r.period, r.status AS run_status,
            p.earnings, p.deductions, p.gross, p.net, p.worked_days
     FROM payslips p
     JOIN payroll_runs r ON r.id = p.run_id
     WHERE p.employee_id = $1 AND r.status IN ('approved','paid')
     ORDER BY r.period DESC`,
    [emp.id]
  );
  return rows;
}
