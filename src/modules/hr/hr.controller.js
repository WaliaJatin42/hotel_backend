import { parseOrThrow, UUID_REGEX } from '../../common/validation.js';
import { AppError } from '../../common/errors.js';
import {
  addEmployeeDocumentSchema,
  attCorrectParamSchema,
  clockEventSchema,
  correctAttendanceSchema,
  createDepartmentSchema,
  createDesignationSchema,
  createEmployeeSchema,
  createLeaveRequestSchema,
  createLeaveTypeSchema,
  createPayrollRunSchema,
  createShiftTemplateSchema,
  createUserForEmployeeSchema,
  decideLeaveSchema,
  hotelIdParamSchema,
  hotelItemParamSchema,
  idParamSchema,
  listEmployeesQuerySchema,
  listLeaveRequestsQuerySchema,
  publishRosterSchema,
  rosterRangeQuerySchema,
  terminateEmployeeSchema,
  transferEmployeeSchema,
  updateDepartmentSchema,
  updateDesignationSchema,
  updateEmployeeSchema,
  upsertRosterSchema,
  upsertSalaryStructureSchema,
} from './hr.schema.js';
import * as svc from './hr.service.js';

function assertUuid(v, label = 'id') {
  if (!UUID_REGEX.test(v)) throw new AppError(400, `Invalid ${label}`);
}

export async function listDepartmentsHandler(_req, res) { res.json({ data: await svc.listDepartments() }); }
export async function createDepartmentHandler(req, res) { res.status(201).json({ data: await svc.createDepartment(parseOrThrow(createDepartmentSchema, req.body), req.user) }); }
export async function updateDepartmentHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  res.json({ data: await svc.updateDepartment(id, parseOrThrow(updateDepartmentSchema, req.body), req.user) });
}
export async function deleteDepartmentHandler(req, res) {
  await svc.deleteDepartment(parseOrThrow(idParamSchema, req.params).id, req.user);
  res.status(204).send();
}

export async function listDesignationsHandler(_req, res) { res.json({ data: await svc.listDesignations() }); }
export async function createDesignationHandler(req, res) { res.status(201).json({ data: await svc.createDesignation(parseOrThrow(createDesignationSchema, req.body), req.user) }); }
export async function updateDesignationHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  res.json({ data: await svc.updateDesignation(id, parseOrThrow(updateDesignationSchema, req.body), req.user) });
}
export async function deleteDesignationHandler(req, res) {
  await svc.deleteDesignation(parseOrThrow(idParamSchema, req.params).id, req.user);
  res.status(204).send();
}

export async function listEmployeesHandler(req, res) { res.json({ data: await svc.listEmployees(parseOrThrow(listEmployeesQuerySchema, req.query)) }); }
export async function getEmployeeHandler(req, res) { res.json({ data: await svc.getEmployeeById(parseOrThrow(idParamSchema, req.params).id) }); }
export async function createEmployeeHandler(req, res) { res.status(201).json({ data: await svc.createEmployee(parseOrThrow(createEmployeeSchema, req.body), req.user) }); }
export async function updateEmployeeHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  res.json({ data: await svc.updateEmployee(id, parseOrThrow(updateEmployeeSchema, req.body), req.user) });
}
export async function createUserForEmployeeHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  res.status(201).json({ data: await svc.createUserForEmployee(id, parseOrThrow(createUserForEmployeeSchema, req.body), req.user) });
}
export async function transferEmployeeHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  res.json({ data: await svc.transferEmployee(id, parseOrThrow(transferEmployeeSchema, req.body), req.user) });
}
export async function terminateEmployeeHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  res.json({ data: await svc.terminateEmployee(id, parseOrThrow(terminateEmployeeSchema, req.body), req.user) });
}
export async function listEmployeeDocumentsHandler(req, res) { res.json({ data: await svc.listEmployeeDocuments(parseOrThrow(idParamSchema, req.params).id) }); }
export async function addEmployeeDocumentHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  res.status(201).json({ data: await svc.addEmployeeDocument(id, parseOrThrow(addEmployeeDocumentSchema, req.body), req.user) });
}
export async function deleteEmployeeDocumentHandler(req, res) {
  assertUuid(req.params.id, 'id');
  assertUuid(req.params.docId, 'docId');
  await svc.deleteEmployeeDocument(req.params.id, req.params.docId);
  res.status(204).send();
}

export async function listShiftTemplatesHandler(req, res) { res.json({ data: await svc.listShiftTemplates(parseOrThrow(hotelIdParamSchema, req.params).hotelId) }); }
export async function createShiftTemplateHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  res.status(201).json({ data: await svc.createShiftTemplate(hotelId, parseOrThrow(createShiftTemplateSchema, req.body), req.user) });
}
export async function getRosterHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  res.json({ data: await svc.getRoster(hotelId, parseOrThrow(rosterRangeQuerySchema, req.query)) });
}
export async function upsertRosterHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const { entries } = parseOrThrow(upsertRosterSchema, req.body);
  res.status(201).json({ data: await svc.createRosterEntries(hotelId, entries, req.user) });
}
export async function publishRosterHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  res.json({ data: await svc.publishRoster(hotelId, parseOrThrow(publishRosterSchema, req.body), req.user) });
}

export async function clockInHandler(req, res) { res.status(201).json({ data: await svc.recordClockEvent(req.user.id, 'clock_in', parseOrThrow(clockEventSchema, req.body ?? {})) }); }
export async function clockOutHandler(req, res) { res.status(201).json({ data: await svc.recordClockEvent(req.user.id, 'clock_out', parseOrThrow(clockEventSchema, req.body ?? {})) }); }
export async function listAttendanceHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  res.json({ data: await svc.listAttendance(hotelId, parseOrThrow(rosterRangeQuerySchema, req.query)) });
}
export async function correctAttendanceHandler(req, res) {
  const { hotelId, employeeId, date } = parseOrThrow(attCorrectParamSchema, req.params);
  res.json({ data: await svc.correctAttendance(hotelId, employeeId, date, parseOrThrow(correctAttendanceSchema, req.body), req.user) });
}

export async function listLeaveTypesHandler(_req, res) { res.json({ data: await svc.listLeaveTypes() }); }
export async function createLeaveTypeHandler(req, res) { res.status(201).json({ data: await svc.createLeaveType(parseOrThrow(createLeaveTypeSchema, req.body), req.user) }); }
export async function myLeaveBalancesHandler(req, res) { res.json({ data: await svc.getMyLeaveBalances(req.user.id) }); }
export async function createLeaveRequestHandler(req, res) { res.status(201).json({ data: await svc.createLeaveRequest(req.user.id, parseOrThrow(createLeaveRequestSchema, req.body)) }); }
export async function listLeaveRequestsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  res.json({ data: await svc.listLeaveRequests(hotelId, parseOrThrow(listLeaveRequestsQuerySchema, req.query)) });
}
export async function decideLeaveRequestHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  res.json({ data: await svc.decideLeaveRequest(hotelId, id, parseOrThrow(decideLeaveSchema, req.body), req.user) });
}

export async function getSalaryHandler(req, res) { res.json({ data: await svc.getEmployeeSalary(parseOrThrow(idParamSchema, req.params).id, req.user) }); }
export async function upsertSalaryHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  res.json({ data: await svc.upsertEmployeeSalary(id, parseOrThrow(upsertSalaryStructureSchema, req.body), req.user) });
}
export async function createPayrollRunHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  res.status(201).json({ data: await svc.createPayrollRun(hotelId, parseOrThrow(createPayrollRunSchema, req.body), req.user) });
}
export async function calculatePayrollRunHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  res.json({ data: await svc.calculatePayrollRun(hotelId, id, req.user) });
}
export async function approvePayrollRunHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  res.json({ data: await svc.approvePayrollRun(hotelId, id, req.user) });
}
export async function listRunPayslipsHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  res.json({ data: await svc.listRunPayslips(hotelId, id) });
}
export async function myPayslipsHandler(req, res) { res.json({ data: await svc.getMyPayslips(req.user.id) }); }
