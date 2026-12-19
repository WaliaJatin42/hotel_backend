import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requireGlobalPermission, requirePermission } from '../../common/permissions.js';
import * as ctrl from './maintenance.controller.js';

export const vendorsRouter = Router();
vendorsRouter.use(authenticate);
vendorsRouter.get('/', requireGlobalPermission('vendor.read'), ctrl.listVendorsHandler);
vendorsRouter.get('/:id', requireGlobalPermission('vendor.read'), ctrl.getVendorHandler);
vendorsRouter.post('/', requireGlobalPermission('vendor.create'), ctrl.createVendorHandler);
vendorsRouter.patch('/:id', requireGlobalPermission('vendor.edit'), ctrl.updateVendorHandler);
vendorsRouter.delete('/:id', requireGlobalPermission('vendor.delete'), ctrl.deleteVendorHandler);

export const assetsRouter = Router({ mergeParams: true });
assetsRouter.use(authenticate);
assetsRouter.get('/alerts/warranty', requirePermission('asset.read'), ctrl.getWarrantyAlertsHandler);
assetsRouter.get('/', requirePermission('asset.read'), ctrl.listAssetsHandler);
assetsRouter.post('/', requirePermission('asset.create'), ctrl.createAssetHandler);
assetsRouter.get('/:id/history', requirePermission('asset.read'), ctrl.getAssetHistoryHandler);
assetsRouter.get('/:id', requirePermission('asset.read'), ctrl.getAssetHandler);
assetsRouter.patch('/:id', requirePermission('asset.edit'), ctrl.updateAssetHandler);
assetsRouter.delete('/:id', requirePermission('asset.delete'), ctrl.deleteAssetHandler);

export const pmSchedulesRouter = Router({ mergeParams: true });
pmSchedulesRouter.use(authenticate);
pmSchedulesRouter.get('/', requirePermission('pm_schedule.read'), ctrl.listPmSchedulesHandler);
pmSchedulesRouter.post('/generate', requirePermission('pm_schedule.edit'), ctrl.generatePmWorkOrdersHandler);
pmSchedulesRouter.post('/', requirePermission('pm_schedule.create'), ctrl.createPmScheduleHandler);
pmSchedulesRouter.patch('/:id', requirePermission('pm_schedule.edit'), ctrl.updatePmScheduleHandler);
pmSchedulesRouter.delete('/:id', requirePermission('pm_schedule.delete'), ctrl.deletePmScheduleHandler);

export const workOrdersRouter = Router({ mergeParams: true });
workOrdersRouter.use(authenticate);
workOrdersRouter.get('/alerts/escalations', requirePermission('work_order.read'), ctrl.getEscalationAlertsHandler);
workOrdersRouter.get('/', requirePermission('work_order.read'), ctrl.listWorkOrdersHandler);
workOrdersRouter.post('/', requirePermission('work_order.create'), ctrl.createWorkOrderHandler);
workOrdersRouter.get('/:id', requirePermission('work_order.read'), ctrl.getWorkOrderHandler);
workOrdersRouter.patch('/:id', requirePermission('work_order.edit'), ctrl.updateWorkOrderHandler);
workOrdersRouter.post('/:id/assign', requirePermission('work_order.assign'), ctrl.assignWorkOrderHandler);
workOrdersRouter.post('/:id/start', requirePermission('work_order.complete'), ctrl.startWorkOrderHandler);
workOrdersRouter.post('/:id/hold', requirePermission('work_order.edit'), ctrl.holdWorkOrderHandler);
workOrdersRouter.post('/:id/complete', requirePermission('work_order.complete'), ctrl.completeWorkOrderHandler);
workOrdersRouter.post('/:id/verify', requirePermission('work_order.verify'), ctrl.verifyWorkOrderHandler);
workOrdersRouter.post('/:id/cancel', requirePermission('work_order.edit'), ctrl.cancelWorkOrderHandler);
workOrdersRouter.post('/:id/comments', requirePermission('work_order.create'), ctrl.addWorkOrderCommentHandler);
workOrdersRouter.post('/:id/parts', requirePermission('work_order.complete'), ctrl.addWorkOrderPartHandler);
