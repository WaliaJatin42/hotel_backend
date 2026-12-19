import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requireGlobalPermission, requirePermission } from '../../common/permissions.js';
import * as ctrl from './hr.controller.js';

export const departmentsRouter = Router();
departmentsRouter.use(authenticate);
departmentsRouter.get('/', requireGlobalPermission('department.read'), ctrl.listDepartmentsHandler);
departmentsRouter.post('/', requireGlobalPermission('department.create'), ctrl.createDepartmentHandler);
departmentsRouter.patch('/:id', requireGlobalPermission('department.edit'), ctrl.updateDepartmentHandler);
departmentsRouter.delete('/:id', requireGlobalPermission('department.delete'), ctrl.deleteDepartmentHandler);

export const designationsRouter = Router();
designationsRouter.use(authenticate);
designationsRouter.get('/', requireGlobalPermission('department.read'), ctrl.listDesignationsHandler);
designationsRouter.post('/', requireGlobalPermission('department.create'), ctrl.createDesignationHandler);
designationsRouter.patch('/:id', requireGlobalPermission('department.edit'), ctrl.updateDesignationHandler);
designationsRouter.delete('/:id', requireGlobalPermission('department.delete'), ctrl.deleteDesignationHandler);

export const employeesRouter = Router();
employeesRouter.use(authenticate);
employeesRouter.get('/', requireGlobalPermission('employee.read'), ctrl.listEmployeesHandler);
employeesRouter.post('/', requireGlobalPermission('employee.create'), ctrl.createEmployeeHandler);
employeesRouter.get('/:id', requireGlobalPermission('employee.read'), ctrl.getEmployeeHandler);
employeesRouter.patch('/:id', requireGlobalPermission('employee.edit'), ctrl.updateEmployeeHandler);
employeesRouter.post('/:id/create-user', requireGlobalPermission('employee.edit', 'user.create'), ctrl.createUserForEmployeeHandler);
employeesRouter.post('/:id/transfer', requireGlobalPermission('employee.edit'), ctrl.transferEmployeeHandler);
employeesRouter.post('/:id/terminate', requireGlobalPermission('employee.terminate'), ctrl.terminateEmployeeHandler);
employeesRouter.get('/:id/documents', requireGlobalPermission('employee_document.read'), ctrl.listEmployeeDocumentsHandler);
employeesRouter.post('/:id/documents', requireGlobalPermission('employee_document.create'), ctrl.addEmployeeDocumentHandler);
employeesRouter.delete('/:id/documents/:docId', requireGlobalPermission('employee_document.delete'), ctrl.deleteEmployeeDocumentHandler);
employeesRouter.get('/:id/salary', requireGlobalPermission('payroll.read'), ctrl.getSalaryHandler);
employeesRouter.put('/:id/salary', requireGlobalPermission('payroll.run'), ctrl.upsertSalaryHandler);

export const shiftTemplatesRouter = Router({ mergeParams: true });
shiftTemplatesRouter.use(authenticate);
shiftTemplatesRouter.get('/', requirePermission('roster.read'), ctrl.listShiftTemplatesHandler);
shiftTemplatesRouter.post('/', requirePermission('roster.edit'), ctrl.createShiftTemplateHandler);

export const rosterRouter = Router({ mergeParams: true });
rosterRouter.use(authenticate);
rosterRouter.get('/', requirePermission('roster.read'), ctrl.getRosterHandler);
rosterRouter.put('/', requirePermission('roster.edit'), ctrl.upsertRosterHandler);
rosterRouter.post('/publish', requirePermission('roster.edit'), ctrl.publishRosterHandler);

export const hotelAttendanceRouter = Router({ mergeParams: true });
hotelAttendanceRouter.use(authenticate);
hotelAttendanceRouter.get('/', requirePermission('attendance.read'), ctrl.listAttendanceHandler);
hotelAttendanceRouter.post('/:employeeId/:date/correct', requirePermission('attendance.edit'), ctrl.correctAttendanceHandler);

export const leaveTypesRouter = Router();
leaveTypesRouter.use(authenticate);
leaveTypesRouter.get('/', ctrl.listLeaveTypesHandler);
leaveTypesRouter.post('/', requireGlobalPermission('leave.manage_types'), ctrl.createLeaveTypeHandler);

export const hotelLeaveRequestsRouter = Router({ mergeParams: true });
hotelLeaveRequestsRouter.use(authenticate);
hotelLeaveRequestsRouter.get('/', requirePermission('leave.read'), ctrl.listLeaveRequestsHandler);
hotelLeaveRequestsRouter.post('/:id/decision', requirePermission('leave.approve'), ctrl.decideLeaveRequestHandler);

export const payrollRunsRouter = Router({ mergeParams: true });
payrollRunsRouter.use(authenticate);
payrollRunsRouter.post('/', requirePermission('payroll.run'), ctrl.createPayrollRunHandler);
payrollRunsRouter.post('/:id/calculate', requirePermission('payroll.run'), ctrl.calculatePayrollRunHandler);
payrollRunsRouter.post('/:id/approve', requirePermission('payroll.approve'), ctrl.approvePayrollRunHandler);
payrollRunsRouter.get('/:id/payslips', requirePermission('payroll.read'), ctrl.listRunPayslipsHandler);

export const meHrRouter = Router();
meHrRouter.use(authenticate);
meHrRouter.post('/attendance/clock-in', ctrl.clockInHandler);
meHrRouter.post('/attendance/clock-out', ctrl.clockOutHandler);
meHrRouter.get('/leave-balances', ctrl.myLeaveBalancesHandler);
meHrRouter.post('/leave-requests', ctrl.createLeaveRequestHandler);
meHrRouter.get('/payslips', ctrl.myPayslipsHandler);
