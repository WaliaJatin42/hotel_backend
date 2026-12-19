import { parseOrThrow } from '../../common/validation.js';
import {
  accountMapsSchema,
  accountingExportSchema,
  accountingPreviewQuerySchema,
  completeLockCommandSchema,
  createIntegrationSchema,
  createLockAgentSchema,
  createLockCommandSchema,
  createWebhookSubscriptionSchema,
  hotelIdParamSchema,
  hotelItemParamSchema,
  idParamSchema,
  listLockCommandsQuerySchema,
  listStatutoryQuerySchema,
  submitStatutorySchema,
  updateIntegrationSchema,
  updateWebhookSubscriptionSchema,
} from './integrations.schema.js';
import * as svc from './integrations.service.js';

export async function listIntegrationsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  res.json({ data: await svc.listIntegrations(hotelId) });
}
export async function createIntegrationHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createIntegrationSchema, req.body);
  res.status(201).json({ data: await svc.createIntegration(hotelId, body, req.user) });
}
export async function updateIntegrationHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(updateIntegrationSchema, req.body);
  res.json({ data: await svc.updateIntegration(hotelId, id, body, req.user) });
}
export async function deleteIntegrationHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  await svc.deleteIntegration(hotelId, id, req.user);
  res.status(204).send();
}
export async function testIntegrationHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  res.json({ data: await svc.testIntegration(hotelId, id) });
}
export async function listIntegrationLogsHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  res.json({ data: await svc.listIntegrationLogs(hotelId, id) });
}
export async function getAccountMapsHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  res.json({ data: await svc.getAccountMaps(hotelId, id) });
}
export async function setAccountMapsHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const { maps } = parseOrThrow(accountMapsSchema, req.body);
  res.json({ data: await svc.setAccountMaps(hotelId, id, maps, req.user) });
}

export async function previewAccountingExportHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const q = parseOrThrow(accountingPreviewQuerySchema, req.query);
  res.json({ data: await svc.previewAccountingExport(hotelId, q) });
}
export async function createAccountingExportHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(accountingExportSchema, req.body);
  res.status(201).json({ data: await svc.createAccountingExport(hotelId, body, req.user) });
}
export async function getAccountingBatchHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  res.json({ data: await svc.getAccountingBatch(hotelId, id) });
}
export async function voidAccountingBatchHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  res.json({ data: await svc.voidAccountingBatch(hotelId, id, req.user) });
}

export async function listStatutoryHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const q = parseOrThrow(listStatutoryQuerySchema, req.query);
  res.json({ data: await svc.listStatutorySubmissions(hotelId, q) });
}
export async function submitStatutoryHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(submitStatutorySchema, req.body ?? {});
  res.json({ data: await svc.submitStatutorySubmission(hotelId, id, body, req.user) });
}

export async function listLockAgentsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  res.json({ data: await svc.listLockAgents(hotelId) });
}
export async function createLockAgentHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createLockAgentSchema, req.body);
  res.status(201).json({ data: await svc.createLockAgent(hotelId, body, req.user) });
}
export async function listLockCommandsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const q = parseOrThrow(listLockCommandsQuerySchema, req.query);
  res.json({ data: await svc.listLockCommands(hotelId, q) });
}
export async function createLockCommandHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createLockCommandSchema, req.body);
  res.status(201).json({ data: await svc.createLockCommand(hotelId, body, req.user) });
}
export async function agentPollCommandHandler(req, res) {
  const agent = await svc.authenticateLockAgent(req.headers['x-agent-token']);
  res.json({ data: await svc.pollNextLockCommand(agent) });
}
export async function agentCompleteCommandHandler(req, res) {
  const agent = await svc.authenticateLockAgent(req.headers['x-agent-token']);
  const { id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(completeLockCommandSchema, req.body);
  res.json({ data: await svc.completeLockCommand(agent, id, body) });
}

export async function listWebhookSubscriptionsHandler(_req, res) {
  res.json({ data: await svc.listWebhookSubscriptions() });
}
export async function createWebhookSubscriptionHandler(req, res) {
  const body = parseOrThrow(createWebhookSubscriptionSchema, req.body);
  res.status(201).json({ data: await svc.createWebhookSubscription(body, req.user) });
}
export async function updateWebhookSubscriptionHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(updateWebhookSubscriptionSchema, req.body);
  res.json({ data: await svc.updateWebhookSubscription(id, body, req.user) });
}
export async function deleteWebhookSubscriptionHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  await svc.deleteWebhookSubscription(id, req.user);
  res.status(204).send();
}
export async function listWebhookDeliveriesHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  res.json({ data: await svc.listWebhookDeliveries(id) });
}
export async function retryWebhookDeliveryHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  res.json({ data: await svc.retryWebhookDelivery(id, req.user) });
}
