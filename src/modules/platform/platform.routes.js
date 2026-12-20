import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import * as c from './platform.controller.js';

export const platformRouter = Router();
platformRouter.use(authenticate);

platformRouter.get('/tenants', requirePermission('tenant.read'), c.listTenants);
platformRouter.post('/tenants', requirePermission('tenant.create'), c.createTenant);
platformRouter.get('/plans', requirePermission('tenant.read'), c.listPlans);
platformRouter.post('/plans', requirePermission('tenant.edit'), c.createPlan);

platformRouter.get('/me/devices', c.listMyDevices);
platformRouter.post('/me/devices', c.registerMyDevice);
platformRouter.post('/devices/:id/revoke', requirePermission('device.revoke'), c.revokeDevice);
platformRouter.post('/sync/actions', c.recordClientAction);

platformRouter.get('/languages', c.listLanguages);
platformRouter.put('/translations', requirePermission('translation.edit'), c.upsertTranslation);
platformRouter.get('/currencies', c.listCurrencies);
platformRouter.put('/currencies', requirePermission('currency.edit'), c.upsertCurrency);

platformRouter.post('/files', requirePermission('file.upload'), c.createFileMetadata);
platformRouter.post('/files/:id/ready', requirePermission('file.upload'), c.markFileReady);
platformRouter.delete('/files/:id', requirePermission('file.delete'), c.softDeleteFile);

platformRouter.get('/search', requirePermission('search.read'), c.searchDocuments);
platformRouter.put('/search/documents', requirePermission('search.reindex'), c.upsertSearchDocument);

platformRouter.get('/observability/job-runs', requirePermission('observability.read'), c.listJobRuns);
platformRouter.get('/observability/alerts', requirePermission('observability.read'), c.listSystemAlerts);
platformRouter.post('/observability/alerts/:id/acknowledge', requirePermission('observability.acknowledge'), c.acknowledgeSystemAlert);

platformRouter.get('/api-clients', requirePermission('api_client.read'), c.listApiClients);
platformRouter.post('/api-clients', requirePermission('api_client.create'), c.createApiClient);
platformRouter.post('/api-clients/:id/revoke', requirePermission('api_client.revoke'), c.revokeApiClient);

platformRouter.get('/ai-audit-logs', requirePermission('ai_audit.read'), c.listAiAuditLogs);
platformRouter.post('/ai-audit-logs', requirePermission('ai_audit.approve'), c.createAiAuditLog);
platformRouter.get('/warehouse/sync-state', requirePermission('ai_audit.read'), c.listWarehouseSyncState);

platformRouter.get('/access-reviews', requirePermission('access_review.read'), c.listAccessReviews);
platformRouter.post('/access-reviews', requirePermission('access_review.create'), c.createAccessReview);
platformRouter.post('/access-reviews/:id/items/:userId/decide', requirePermission('access_review.decide'), c.decideAccessReviewItem);
platformRouter.get('/subprocessors', requirePermission('security_register.read'), c.listSubprocessors);
platformRouter.post('/subprocessors', requirePermission('security_register.edit'), c.createSubprocessor);

export const hotelSyncRouter = Router({ mergeParams: true });
hotelSyncRouter.use(authenticate);
hotelSyncRouter.get('/changes', c.getChangesSince);
