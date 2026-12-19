import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requireGlobalPermission, requirePermission } from '../../common/permissions.js';
import * as ctrl from './reports.controller.js';

export const reportsCatalogRouter = Router();
reportsCatalogRouter.use(authenticate);
reportsCatalogRouter.get('/', ctrl.listReportsHandler);
reportsCatalogRouter.post('/:key/run-group', requireGlobalPermission('report.read_financial'), ctrl.runGroupReportHandler);

export const hotelReportsRouter = Router({ mergeParams: true });
hotelReportsRouter.use(authenticate);
hotelReportsRouter.post('/:key/run', ctrl.runReportHandler);
hotelReportsRouter.post('/:key/export', requirePermission('report.export'), ctrl.exportReportHandler);

export const hotelDashboardRouter = Router({ mergeParams: true });
hotelDashboardRouter.use(authenticate);
hotelDashboardRouter.get('/', requirePermission('dashboard.read'), ctrl.getDashboardHandler);

export const hotelStatsRouter = Router({ mergeParams: true });
hotelStatsRouter.use(authenticate);
hotelStatsRouter.post('/rebuild', requirePermission('report.read_financial', 'night_audit.run'), ctrl.rebuildStatsHandler);

export const reportRunsRouter = Router();
reportRunsRouter.use(authenticate);
reportRunsRouter.get('/:id', ctrl.getReportRunHandler);

export const savedReportsRouter = Router();
savedReportsRouter.use(authenticate);
savedReportsRouter.get('/', requireGlobalPermission('report.schedule'), ctrl.listSavedReportsHandler);
savedReportsRouter.post('/', requireGlobalPermission('report.schedule'), ctrl.createSavedReportHandler);
savedReportsRouter.patch('/:id', requireGlobalPermission('report.schedule'), ctrl.updateSavedReportHandler);
savedReportsRouter.delete('/:id', requireGlobalPermission('report.schedule'), ctrl.deleteSavedReportHandler);

export const exchangeRatesRouter = Router();
exchangeRatesRouter.use(authenticate);
exchangeRatesRouter.get('/', requireGlobalPermission('report.read_financial'), ctrl.listExchangeRatesHandler);
exchangeRatesRouter.put('/', requireGlobalPermission('report.schedule'), ctrl.upsertExchangeRateHandler);
