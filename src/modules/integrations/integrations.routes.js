import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requireGlobalPermission, requirePermission } from '../../common/permissions.js';
import * as ctrl from './integrations.controller.js';

export const integrationsRouter = Router({ mergeParams: true });
integrationsRouter.use(authenticate);
integrationsRouter.get('/', requirePermission('integration.read'), ctrl.listIntegrationsHandler);
integrationsRouter.post('/', requirePermission('integration.create'), ctrl.createIntegrationHandler);
integrationsRouter.patch('/:id', requirePermission('integration.edit'), ctrl.updateIntegrationHandler);
integrationsRouter.delete('/:id', requirePermission('integration.delete'), ctrl.deleteIntegrationHandler);
integrationsRouter.post('/:id/test', requirePermission('integration.edit'), ctrl.testIntegrationHandler);
integrationsRouter.get('/:id/logs', requirePermission('integration.read'), ctrl.listIntegrationLogsHandler);
integrationsRouter.get('/:id/account-maps', requirePermission('accounting_export.read'), ctrl.getAccountMapsHandler);
integrationsRouter.put('/:id/account-maps', requirePermission('integration.edit'), ctrl.setAccountMapsHandler);

export const accountingRouter = Router({ mergeParams: true });
accountingRouter.use(authenticate);
accountingRouter.get('/preview', requirePermission('accounting_export.read'), ctrl.previewAccountingExportHandler);
accountingRouter.post('/export', requirePermission('accounting_export.create'), ctrl.createAccountingExportHandler);
accountingRouter.get('/batches/:id', requirePermission('accounting_export.read'), ctrl.getAccountingBatchHandler);
accountingRouter.post('/batches/:id/void', requirePermission('accounting_export.create'), ctrl.voidAccountingBatchHandler);

export const statutoryRouter = Router({ mergeParams: true });
statutoryRouter.use(authenticate);
statutoryRouter.get('/', requirePermission('statutory_report.read'), ctrl.listStatutoryHandler);
statutoryRouter.post('/:id/submit', requirePermission('statutory_report.submit'), ctrl.submitStatutoryHandler);

export const lockAgentsRouter = Router({ mergeParams: true });
lockAgentsRouter.use(authenticate);
lockAgentsRouter.get('/', requirePermission('door_lock.read'), ctrl.listLockAgentsHandler);
lockAgentsRouter.post('/', requirePermission('door_lock.edit'), ctrl.createLockAgentHandler);

export const lockCommandsRouter = Router({ mergeParams: true });
lockCommandsRouter.use(authenticate);
lockCommandsRouter.get('/', requirePermission('door_lock.read'), ctrl.listLockCommandsHandler);
lockCommandsRouter.post('/', requirePermission('door_lock.issue'), ctrl.createLockCommandHandler);

// Outbound-authenticated agent endpoints (on-premise hotel bridge polls outbound over HTTPS).
export const agentLocksRouter = Router();
agentLocksRouter.post('/poll', ctrl.agentPollCommandHandler);
agentLocksRouter.post('/commands/:id/complete', ctrl.agentCompleteCommandHandler);

export const webhookSubscriptionsRouter = Router();
webhookSubscriptionsRouter.use(authenticate);
webhookSubscriptionsRouter.get('/', requireGlobalPermission('webhook.read'), ctrl.listWebhookSubscriptionsHandler);
webhookSubscriptionsRouter.post('/', requireGlobalPermission('webhook.create'), ctrl.createWebhookSubscriptionHandler);
webhookSubscriptionsRouter.patch('/:id', requireGlobalPermission('webhook.edit'), ctrl.updateWebhookSubscriptionHandler);
webhookSubscriptionsRouter.delete('/:id', requireGlobalPermission('webhook.delete'), ctrl.deleteWebhookSubscriptionHandler);
webhookSubscriptionsRouter.get('/:id/deliveries', requireGlobalPermission('webhook.read'), ctrl.listWebhookDeliveriesHandler);

export const webhookDeliveriesRouter = Router();
webhookDeliveriesRouter.use(authenticate);
webhookDeliveriesRouter.post('/:id/retry', requireGlobalPermission('webhook.edit'), ctrl.retryWebhookDeliveryHandler);
