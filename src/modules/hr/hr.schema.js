import { z } from 'zod';
import { isValidCurrencyCode, isValidDate, isValidTime } from '../../common/validation.js';

const uuid = z.string().uuid();
const dateStr = z.string().refine(isValidDate, { message: 'Invalid date (YYYY-MM-DD)' });
const timeStr = z.string().refine(isValidTime, { message: 'Invalid time (HH:MM)' });
const periodStr = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'Invalid period (YYYY-MM)' });
const currencyCode = z.string().trim().length(3).transform((s) => s.toUpperCase()).refine(isValidCurrencyCode, {
  message: 'Invalid ISO 4217 currency code',
});

export const idParamSchema = z.strictObject({ id: uuid });
export const hotelIdParamSchema = z.strictObject({ hotelId: uuid });
export const hotelItemParamSchema = z.strictObject({ hotelId: uuid, id: uuid });
export const attCorrectParamSchema = z.strictObject({ hotelId: uuid, employeeId: uuid, date: dateStr });

// Departments & designations
export const createDepartmentSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  head_employee_id: uuid.nullable().optional(),
  is_active: z.boolean().default(true),
});
export const updateDepartmentSchema = createDepartmentSchema.partial().refine(
  (v) => Object.keys(v).length > 0, { message: 'At least one field must be provided' }
);

export const createDesignationSchema = z.strictObject({
  department_id: uuid.nullable().optional(),
  title: z.string().trim().min(1).max(120),
});
export const updateDesignationSchema = createDesignationSchema.partial().refine(
  (v) => Object.keys(v).length > 0, { message: 'At least one field must be provided' }
);

// Employees
export const listEmployeesQuerySchema = z.strictObject({
  hotelId: uuid.optional(),
  departmentId: uuid.optional(),
  status: z.enum(['active', 'on_leave', 'suspended', 'terminated']).optional(),
});

export const createEmployeeSchema = z.strictObject({
  employee_no: z.string().trim().min(1).max(50).optional(),
  user_id: uuid.nullable().optional(),
  hotel_id: uuid,
  department_id: uuid.nullable().optional(),
  designation_id: uuid.nullable().optional(),
  manager_id: uuid.nullable().optional(),
  first_name: z.string().trim().min(1).max(100),
  last_name: z.string().trim().max(100).nullable().optional(),
  email: z.string().trim().email().max(255).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  date_of_birth: dateStr.nullable().optional(),
  gender: z.string().trim().max(30).nullable().optional(),
  address: z.string().trim().max(500).nullable().optional(),
  emergency_contact: z.record(z.string(), z.unknown()).nullable().optional(),
  employment_type: z.enum(['full_time', 'part_time', 'contract', 'casual', 'intern']).default('full_time'),
  join_date: dateStr,
  probation_end: dateStr.nullable().optional(),
  bank_details: z.record(z.string(), z.unknown()).optional(),
});

export const updateEmployeeSchema = createEmployeeSchema.omit({ hotel_id: true, join_date: true }).partial().refine(
  (v) => Object.keys(v).length > 0, { message: 'At least one field must be provided' }
);

export const terminateEmployeeSchema = z.strictObject({
  termination_date: dateStr,
  reason: z.string().trim().min(1).max(500),
});

export const transferEmployeeSchema = z.strictObject({
  to_hotel_id: uuid,
  department_id: uuid.nullable().optional(),
  designation_id: uuid.nullable().optional(),
  effective_date: dateStr,
  reason: z.string().trim().max(500).optional(),
});

export const createUserForEmployeeSchema = z.strictObject({
  email: z.string().trim().email().max(255),
  password: z.string().min(8).max(128).optional(),
  role_ids: z.array(uuid).default([]),
});

export const addEmployeeDocumentSchema = z.strictObject({
  doc_type: z.enum(['contract', 'id', 'certificate', 'other']),
  file_key: z.string().trim().min(1).max(300),
  expiry_date: dateStr.nullable().optional(),
});

// Shifts & Roster
export const createShiftTemplateSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  start_time: timeStr,
  end_time: timeStr,
  crosses_midnight: z.boolean().default(false),
  break_minutes: z.number().int().min(0).max(240).default(0),
});
export const updateShiftTemplateSchema = createShiftTemplateSchema.partial().refine(
  (v) => Object.keys(v).length > 0, { message: 'At least one field must be provided' }
);

export const rosterRangeQuerySchema = z.strictObject({
  from: dateStr,
  to: dateStr,
}).refine((v) => v.to >= v.from, { message: 'to must be >= from' });

export const upsertRosterSchema = z.strictObject({
  entries: z.array(
    z.strictObject({
      employee_id: uuid,
      work_date: dateStr,
      shift_id: uuid.nullable().optional(),
      entry_type: z.enum(['shift', 'day_off', 'leave', 'holiday']).default('shift'),
    })
  ).min(1).max(500),
});

export const publishRosterSchema = z.strictObject({
  from: dateStr,
  to: dateStr,
}).refine((v) => v.to >= v.from, { message: 'to must be >= from' });

// Attendance
export const clockEventSchema = z.strictObject({
  source: z.enum(['web', 'mobile', 'device', 'manual']).default('web'),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
});

export const correctAttendanceSchema = z.strictObject({
  status: z.enum(['present', 'absent', 'late', 'half_day', 'leave', 'holiday', 'day_off']).optional(),
  worked_minutes: z.number().int().min(0).max(1440).optional(),
  overtime_minutes: z.number().int().min(0).max(960).optional(),
  late_minutes: z.number().int().min(0).max(960).optional(),
  reason: z.string().trim().min(1).max(300),
});

// Leave
export const createLeaveTypeSchema = z.strictObject({
  code: z.string().trim().min(1).max(30).transform((s) => s.toUpperCase()),
  name: z.string().trim().min(1).max(100),
  is_paid: z.boolean().default(true),
  annual_quota: z.number().min(0).max(365).default(0),
  carry_forward_max: z.number().min(0).max(365).default(0),
  requires_document: z.boolean().default(false),
});
export const updateLeaveTypeSchema = createLeaveTypeSchema.partial().refine(
  (v) => Object.keys(v).length > 0, { message: 'At least one field must be provided' }
);

export const createLeaveRequestSchema = z.strictObject({
  leave_type_id: uuid,
  from_date: dateStr,
  to_date: dateStr,
  days: z.number().positive().max(365),
  reason: z.string().trim().max(500).optional(),
}).refine((v) => v.to_date >= v.from_date, { message: 'to_date must be >= from_date' });

export const listLeaveRequestsQuerySchema = z.strictObject({
  status: z.enum(['pending', 'approved', 'rejected', 'cancelled']).optional(),
});

export const decideLeaveSchema = z.strictObject({
  decision: z.enum(['approved', 'rejected']),
  note: z.string().trim().max(500).optional(),
});

// Salary & Payroll
export const upsertSalaryStructureSchema = z.strictObject({
  effective_from: dateStr,
  currency_code: currencyCode,
  pay_basis: z.enum(['monthly', 'hourly', 'daily']).default('monthly'),
  base_amount: z.number().min(0).max(99999999),
  components: z.array(
    z.strictObject({
      name: z.string().trim().min(1).max(100),
      type: z.enum(['earning', 'deduction']),
      mode: z.enum(['fixed', 'percent']).default('fixed'),
      value: z.number().min(0).max(99999999),
    })
  ).default([]),
});

export const createPayrollRunSchema = z.strictObject({
  period: periodStr,
});
