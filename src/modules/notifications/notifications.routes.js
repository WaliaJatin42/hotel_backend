import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requireGlobalPermission, requirePermission } from '../../common/permissions.js';
import * as ctrl from './notifications.controller.js';

export const notificationTemplatesRouter = Router();
notificationTemplatesRouter.use(authenticate);
notificationTemplatesRouter.get('/', requireGlobalPermission('notification_template.read'), ctrl.listTemplatesHandler);
notificationTemplatesRouter.post('/', requireGlobalPermission('notification_template.create'), ctrl.createTemplateHandler);
notificationTemplatesRouter.patch('/:id', requireGlobalPermission('notification_template.edit'), ctrl.updateTemplateHandler);
notificationTemplatesRouter.delete('/:id', requireGlobalPermission('notification_template.delete'), ctrl.deleteTemplateHandler);
notificationTemplatesRouter.post('/:id/preview', requireGlobalPermission('notification_template.read'), ctrl.previewTemplateHandler);
notificationTemplatesRouter.post('/:id/test', requireGlobalPermission('notification_template.edit'), ctrl.testTemplateHandler);

export const notificationRulesRouter = Router();
notificationRulesRouter.use(authenticate);
notificationRulesRouter.get('/', requireGlobalPermission('notification_rule.read'), ctrl.listRulesHandler);
notificationRulesRouter.put('/', requireGlobalPermission('notification_rule.edit'), ctrl.upsertRuleHandler);

export const notificationProvidersRouter = Router();
notificationProvidersRouter.use(authenticate);
notificationProvidersRouter.get('/', requireGlobalPermission('notification_provider.read'), ctrl.listProvidersHandler);
notificationProvidersRouter.put('/', requireGlobalPermission('notification_provider.edit'), ctrl.upsertProviderHandler);

export const hotelNotificationsRouter = Router({ mergeParams: true });
hotelNotificationsRouter.use(authenticate);
hotelNotificationsRouter.get('/', requirePermission('notification.read'), ctrl.listNotificationsHandler);
hotelNotificationsRouter.post('/:id/resend', requirePermission('notification.resend'), ctrl.resendNotificationHandler);

export const notificationWebhooksRouter = Router();
notificationWebhooksRouter.post('/:provider', ctrl.webhookHandler);

export const unsubscribeRouter = Router();
unsubscribeRouter.get('/:token', ctrl.unsubscribeHandler);

export const meNotificationsRouter = Router();
meNotificationsRouter.use(authenticate);
meNotificationsRouter.get('/notifications', ctrl.listMyNotificationsHandler);
meNotificationsRouter.post('/notifications/read-all', ctrl.markAllInAppReadHandler);
meNotificationsRouter.post('/notifications/:id/read', ctrl.markInAppReadHandler);
meNotificationsRouter.post('/devices', ctrl.registerDeviceHandler);
