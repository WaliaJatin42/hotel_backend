import { parseOrThrow } from '../../common/validation.js';
import {
  createTemplateSchema,
  hotelIdParamSchema,
  hotelItemParamSchema,
  idParamSchema,
  listNotificationsQuerySchema,
  listRulesQuerySchema,
  listTemplatesQuerySchema,
  previewTemplateSchema,
  providerParamSchema,
  registerDeviceSchema,
  testTemplateSchema,
  unsubParamSchema,
  upsertProviderSchema,
  upsertRuleSchema,
  updateTemplateSchema,
  webhookBodySchema,
} from './notifications.schema.js';
import * as svc from './notifications.service.js';

export async function listTemplatesHandler(req, res) {
  const q = parseOrThrow(listTemplatesQuerySchema, req.query);
  res.json({ data: await svc.listTemplates(q) });
}
export async function createTemplateHandler(req, res) {
  const body = parseOrThrow(createTemplateSchema, req.body);
  res.status(201).json({ data: await svc.createTemplate(body, req.user) });
}
export async function updateTemplateHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(updateTemplateSchema, req.body);
  res.json({ data: await svc.updateTemplate(id, body, req.user) });
}
export async function deleteTemplateHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  await svc.deleteTemplate(id, req.user);
  res.status(204).send();
}
export async function previewTemplateHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  const { variables } = parseOrThrow(previewTemplateSchema, req.body);
  res.json({ data: await svc.previewTemplate(id, variables) });
}
export async function testTemplateHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(testTemplateSchema, req.body);
  res.json({ data: await svc.testSendTemplate(id, body, req.user) });
}

export async function listRulesHandler(req, res) {
  const q = parseOrThrow(listRulesQuerySchema, req.query);
  res.json({ data: await svc.listRules(q) });
}
export async function upsertRuleHandler(req, res) {
  const body = parseOrThrow(upsertRuleSchema, req.body);
  res.json({ data: await svc.upsertRule(body, req.user) });
}

export async function listNotificationsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const q = parseOrThrow(listNotificationsQuerySchema, req.query);
  res.json({ data: await svc.listNotifications(hotelId, q) });
}
export async function resendNotificationHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  res.status(201).json({ data: await svc.resendNotification(hotelId, id, req.user) });
}

export async function listProvidersHandler(_req, res) {
  res.json({ data: await svc.listProviders() });
}
export async function upsertProviderHandler(req, res) {
  const body = parseOrThrow(upsertProviderSchema, req.body);
  res.json({ data: await svc.upsertProvider(body, req.user) });
}

export async function webhookHandler(req, res) {
  const { provider } = parseOrThrow(providerParamSchema, req.params);
  const body = parseOrThrow(webhookBodySchema, req.body);
  const sig = req.headers['x-webhook-signature'];
  const rawBody = req.rawBody ?? JSON.stringify(req.body);
  res.json({ data: await svc.processNotificationWebhook(provider, rawBody, sig, body) });
}

export async function unsubscribeHandler(req, res) {
  const { token } = parseOrThrow(unsubParamSchema, req.params);
  res.json({ data: await svc.processUnsubscribe(token) });
}

export async function listMyNotificationsHandler(req, res) {
  res.json({ data: await svc.listMyInAppNotifications(req.user.id) });
}
export async function markInAppReadHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  res.json({ data: await svc.markInAppRead(req.user.id, id) });
}
export async function markAllInAppReadHandler(req, res) {
  res.json({ data: await svc.markAllInAppRead(req.user.id) });
}
export async function registerDeviceHandler(req, res) {
  const body = parseOrThrow(registerDeviceSchema, req.body);
  res.status(201).json({ data: await svc.registerDeviceToken(req.user.id, body) });
}
