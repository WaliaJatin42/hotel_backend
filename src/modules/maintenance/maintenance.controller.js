import { parseOrThrow } from '../../common/validation.js';
import {
  addWorkOrderPartSchema,
  assignWorkOrderSchema,
  cancelWorkOrderSchema,
  commentWorkOrderSchema,
  completeWorkOrderSchema,
  createAssetSchema,
  createPmScheduleSchema,
  createVendorSchema,
  createWorkOrderSchema,
  holdWorkOrderSchema,
  hotelIdParamSchema,
  hotelItemParamSchema,
  idParamSchema,
  listAssetsQuerySchema,
  listVendorsQuerySchema,
  listWorkOrdersQuerySchema,
  updateAssetSchema,
  updatePmScheduleSchema,
  updateVendorSchema,
  updateWorkOrderSchema,
  verifyWorkOrderSchema,
  warrantyAlertQuerySchema,
} from './maintenance.schema.js';
import * as svc from './maintenance.service.js';

// Vendors
export async function listVendorsHandler(req, res) {
  const q = parseOrThrow(listVendorsQuerySchema, req.query);
  res.json({ data: await svc.listVendors(q) });
}
export async function getVendorHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  res.json({ data: await svc.getVendorById(id) });
}
export async function createVendorHandler(req, res) {
  const body = parseOrThrow(createVendorSchema, req.body);
  res.status(201).json({ data: await svc.createVendor(body, req.user) });
}
export async function updateVendorHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(updateVendorSchema, req.body);
  res.json({ data: await svc.updateVendor(id, body, req.user) });
}
export async function deleteVendorHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  await svc.deleteVendor(id, req.user);
  res.status(204).send();
}

// Assets
export async function listAssetsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const q = parseOrThrow(listAssetsQuerySchema, req.query);
  res.json({ data: await svc.listAssets(hotelId, q) });
}
export async function getWarrantyAlertsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const { days } = parseOrThrow(warrantyAlertQuerySchema, req.query);
  res.json(await svc.getWarrantyAlerts(hotelId, days));
}
export async function getAssetHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  res.json({ data: await svc.getAssetById(hotelId, id) });
}
export async function getAssetHistoryHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  res.json({ data: await svc.getAssetHistory(hotelId, id) });
}
export async function createAssetHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createAssetSchema, req.body);
  res.status(201).json({ data: await svc.createAsset(hotelId, body, req.user) });
}
export async function updateAssetHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(updateAssetSchema, req.body);
  res.json({ data: await svc.updateAsset(hotelId, id, body, req.user) });
}
export async function deleteAssetHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  await svc.deleteAsset(hotelId, id, req.user);
  res.status(204).send();
}

// PM Schedules
export async function listPmSchedulesHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  res.json({ data: await svc.listPmSchedules(hotelId) });
}
export async function createPmScheduleHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createPmScheduleSchema, req.body);
  res.status(201).json({ data: await svc.createPmSchedule(hotelId, body, req.user) });
}
export async function generatePmWorkOrdersHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  res.json({ data: await svc.generatePreventiveWorkOrders(hotelId) });
}
export async function updatePmScheduleHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(updatePmScheduleSchema, req.body);
  res.json({ data: await svc.updatePmSchedule(hotelId, id, body, req.user) });
}
export async function deletePmScheduleHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  await svc.deletePmSchedule(hotelId, id, req.user);
  res.status(204).send();
}

// Work Orders
export async function listWorkOrdersHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const q = parseOrThrow(listWorkOrdersQuerySchema, req.query);
  res.json({ data: await svc.listWorkOrders(hotelId, q) });
}
export async function getEscalationAlertsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  res.json({ data: await svc.getEscalationAlerts(hotelId) });
}
export async function getWorkOrderHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  res.json({ data: await svc.getWorkOrderById(hotelId, id) });
}
export async function createWorkOrderHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createWorkOrderSchema, req.body);
  res.status(201).json({ data: await svc.createWorkOrder(hotelId, body, req.user) });
}
export async function updateWorkOrderHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(updateWorkOrderSchema, req.body);
  res.json({ data: await svc.updateWorkOrder(hotelId, id, body, req.user) });
}
export async function assignWorkOrderHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(assignWorkOrderSchema, req.body);
  res.json({ data: await svc.assignWorkOrder(hotelId, id, body, req.user) });
}
export async function startWorkOrderHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  res.json({ data: await svc.startWorkOrder(hotelId, id, req.user) });
}
export async function holdWorkOrderHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(holdWorkOrderSchema, req.body);
  res.json({ data: await svc.holdWorkOrder(hotelId, id, body, req.user) });
}
export async function completeWorkOrderHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(completeWorkOrderSchema, req.body);
  res.json({ data: await svc.completeWorkOrder(hotelId, id, body, req.user) });
}
export async function verifyWorkOrderHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(verifyWorkOrderSchema, req.body);
  res.json({ data: await svc.verifyWorkOrder(hotelId, id, body, req.user) });
}
export async function cancelWorkOrderHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(cancelWorkOrderSchema, req.body);
  res.json({ data: await svc.cancelWorkOrder(hotelId, id, body, req.user) });
}
export async function addWorkOrderCommentHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(commentWorkOrderSchema, req.body);
  res.status(201).json({ data: await svc.addWorkOrderComment(hotelId, id, body, req.user) });
}
export async function addWorkOrderPartHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(addWorkOrderPartSchema, req.body);
  res.status(201).json({ data: await svc.addWorkOrderPart(hotelId, id, body, req.user) });
}
