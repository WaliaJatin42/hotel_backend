import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import * as c from './workplace.controller.js';

export const workplaceGlobalRouter = Router();
workplaceGlobalRouter.use(authenticate);
workplaceGlobalRouter.get('/candidates', requirePermission('recruitment.read'), c.listCandidates);
workplaceGlobalRouter.post('/candidates', requirePermission('recruitment.create'), c.createCandidate);
workplaceGlobalRouter.post('/applications', requirePermission('recruitment.create'), c.createApplication);
workplaceGlobalRouter.get('/training-courses', requirePermission('training.read'), c.listTrainingCourses);
workplaceGlobalRouter.post('/training-courses', requirePermission('training.create'), c.createTrainingCourse);
workplaceGlobalRouter.post('/training-records', requirePermission('training.create'), c.createTrainingRecord);
workplaceGlobalRouter.post('/hr-cases', requirePermission('hr_case.create'), c.createHrCase);
workplaceGlobalRouter.post('/employee-assets', requirePermission('onboarding.edit'), c.createEmployeeAsset);

workplaceGlobalRouter.get('/announcements', requirePermission('announcement.read'), c.listAnnouncements);
workplaceGlobalRouter.post('/announcements', requirePermission('announcement.create'), c.createAnnouncement);
workplaceGlobalRouter.post('/announcements/:id/acknowledge', c.acknowledgeAnnouncement);
workplaceGlobalRouter.get('/tasks', requirePermission('task.read'), c.listTasks);
workplaceGlobalRouter.post('/tasks', requirePermission('task.create'), c.createTask);
workplaceGlobalRouter.post('/tasks/:id/complete', requirePermission('task.edit'), c.completeTask);
workplaceGlobalRouter.get('/sops', requirePermission('sop.read'), c.listSops);
workplaceGlobalRouter.post('/sops', requirePermission('sop.create'), c.createSop);
workplaceGlobalRouter.post('/sops/:id/versions', requirePermission('sop.publish'), c.publishSopVersion);
workplaceGlobalRouter.post('/sops/:id/versions/:version/acknowledge', c.acknowledgeSop);

workplaceGlobalRouter.get('/document-templates', requirePermission('document_template.read'), c.listDocumentTemplates);
workplaceGlobalRouter.post('/document-templates', requirePermission('document_template.create'), c.createDocumentTemplate);
workplaceGlobalRouter.get('/sandbox/status', requirePermission('sandbox.read'), c.getSandboxStatus);

export const hotelWorkplaceRouter = Router({ mergeParams: true });
hotelWorkplaceRouter.use(authenticate);
hotelWorkplaceRouter.get('/job-openings', requirePermission('recruitment.read'), c.listJobOpenings);
hotelWorkplaceRouter.post('/job-openings', requirePermission('recruitment.create'), c.createJobOpening);
hotelWorkplaceRouter.get('/printers', requirePermission('printer.read'), c.listPrinters);
hotelWorkplaceRouter.post('/printers', requirePermission('printer.edit'), c.createPrinter);
hotelWorkplaceRouter.post('/print-jobs', requirePermission('print_job.create'), c.createPrintJob);
hotelWorkplaceRouter.get('/terminals', requirePermission('terminal.read'), c.listTerminals);
hotelWorkplaceRouter.post('/terminals', requirePermission('terminal.edit'), c.createTerminal);
hotelWorkplaceRouter.post('/settlements/import', requirePermission('settlement.import'), c.importSettlementBatch);
hotelWorkplaceRouter.get('/chargebacks', requirePermission('chargeback.read'), c.listChargebacks);
hotelWorkplaceRouter.post('/chargebacks', requirePermission('chargeback.create'), c.createChargeback);
hotelWorkplaceRouter.get('/downtime-events', requirePermission('downtime.read'), c.listDowntimeEvents);
hotelWorkplaceRouter.post('/downtime-events', requirePermission('downtime.declare'), c.declareDowntime);
hotelWorkplaceRouter.post('/downtime-events/:id/late-entries', requirePermission('downtime.declare'), c.createLateEntry);
hotelWorkplaceRouter.post('/downtime-events/:id/reconcile', requirePermission('downtime.reconcile'), c.reconcileDowntime);
