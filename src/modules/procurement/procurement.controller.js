import { parseOrThrow } from '../../common/validation.js';
import {
  adjustStockSchema,
  createGrnSchema,
  createPoSchema,
  createRecipeSchema,
  createRequisitionSchema,
  createStockCountSchema,
  createStockItemSchema,
  createStoreSchema,
  createTransferSchema,
  enterStockCountLinesSchema,
  expiryQuerySchema,
  hotelIdParamSchema,
  hotelItemParamSchema,
  idParamSchema,
  issueStockSchema,
  listPosQuerySchema,
  listStockItemsQuerySchema,
  listStockLevelsQuerySchema,
  listStockMovementsQuerySchema,
  postStockCountSchema,
  setConversionsSchema,
  setReorderLevelsSchema,
  updatePoSchema,
  updateRecipeSchema,
  updateRequisitionSchema,
  updateStockItemSchema,
  updateStoreSchema,
  upsertSupplierItemSchema,
  valuationQuerySchema,
} from './procurement.schema.js';
import * as svc from './procurement.service.js';

// Stock items
export async function listStockItemsHandler(req, res) {
  const q = parseOrThrow(listStockItemsQuerySchema, req.query);
  res.json({ data: await svc.listStockItems(q) });
}
export async function getStockItemHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  res.json({ data: await svc.getStockItemById(id) });
}
export async function createStockItemHandler(req, res) {
  const body = parseOrThrow(createStockItemSchema, req.body);
  res.status(201).json({ data: await svc.createStockItem(body, req.user) });
}
export async function updateStockItemHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(updateStockItemSchema, req.body);
  res.json({ data: await svc.updateStockItem(id, body, req.user) });
}
export async function deleteStockItemHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  await svc.deleteStockItem(id, req.user);
  res.status(204).send();
}
export async function setItemConversionsHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  const { conversions } = parseOrThrow(setConversionsSchema, req.body);
  res.json({ data: await svc.setItemConversions(id, conversions, req.user) });
}
export async function upsertSupplierItemHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(upsertSupplierItemSchema, req.body);
  res.json({ data: await svc.upsertSupplierItem(id, body, req.user) });
}

// Stores
export async function listStoresHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  res.json({ data: await svc.listStores(hotelId) });
}
export async function createStoreHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createStoreSchema, req.body);
  res.status(201).json({ data: await svc.createStore(hotelId, body, req.user) });
}
export async function updateStoreHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(updateStoreSchema, req.body);
  res.json({ data: await svc.updateStore(hotelId, id, body, req.user) });
}
export async function setReorderLevelsHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(setReorderLevelsSchema, req.body);
  res.json({ data: await svc.setStoreReorderLevels(hotelId, id, body, req.user) });
}

// Stock levels & movements
export async function listStockLevelsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const q = parseOrThrow(listStockLevelsQuerySchema, req.query);
  res.json({ data: await svc.listStockLevels(hotelId, q) });
}
export async function listStockMovementsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const q = parseOrThrow(listStockMovementsQuerySchema, req.query);
  res.json({ data: await svc.listStockMovements(hotelId, q) });
}
export async function issueStockHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(issueStockSchema, req.body);
  res.status(201).json({ data: await svc.issueStock(hotelId, body, req.user) });
}
export async function adjustStockHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(adjustStockSchema, req.body);
  res.status(201).json({ data: await svc.adjustStock(hotelId, body, req.user) });
}
export async function createTransferHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createTransferSchema, req.body);
  res.status(201).json({ data: await svc.createTransfer(hotelId, body, req.user) });
}
export async function receiveTransferHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  res.json({ data: await svc.receiveTransfer(hotelId, id, req.user) });
}

// Stock counts
export async function listStockCountsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  res.json({ data: await svc.listStockCounts(hotelId) });
}
export async function createStockCountHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createStockCountSchema, req.body);
  res.status(201).json({ data: await svc.createStockCount(hotelId, body, req.user) });
}
export async function enterStockCountLinesHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(enterStockCountLinesSchema, req.body);
  res.json({ data: await svc.enterStockCountLines(hotelId, id, body, req.user) });
}
export async function postStockCountHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(postStockCountSchema, req.body);
  res.json({ data: await svc.postStockCount(hotelId, id, body, req.user) });
}

// Requisitions
export async function listRequisitionsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  res.json({ data: await svc.listRequisitions(hotelId) });
}
export async function createRequisitionHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createRequisitionSchema, req.body);
  res.status(201).json({ data: await svc.createRequisition(hotelId, body, req.user) });
}
export async function updateRequisitionHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(updateRequisitionSchema, req.body);
  res.json({ data: await svc.updateRequisition(hotelId, id, body, req.user) });
}
export async function approveRequisitionHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  res.json({ data: await svc.approveRequisition(hotelId, id, req.user) });
}

// Purchase orders
export async function listPosHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const q = parseOrThrow(listPosQuerySchema, req.query);
  res.json({ data: await svc.listPurchaseOrders(hotelId, q) });
}
export async function getPoHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  res.json({ data: await svc.getPurchaseOrderById(hotelId, id) });
}
export async function createPoHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createPoSchema, req.body);
  res.status(201).json({ data: await svc.createPurchaseOrder(hotelId, body, req.user) });
}
export async function updatePoHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(updatePoSchema, req.body);
  res.json({ data: await svc.updatePurchaseOrder(hotelId, id, body, req.user) });
}
export async function approvePoHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  res.json({ data: await svc.approvePurchaseOrder(hotelId, id, req.user) });
}
export async function sendPoHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  res.json({ data: await svc.sendPurchaseOrder(hotelId, id, req.user) });
}
export async function cancelPoHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  res.json({ data: await svc.cancelPurchaseOrder(hotelId, id, req.user) });
}

// Goods receipts
export async function createGrnHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createGrnSchema, req.body);
  res.status(201).json({ data: await svc.createGoodsReceipt(hotelId, body, req.user) });
}

// Recipes
export async function listRecipesHandler(_req, res) {
  res.json({ data: await svc.listRecipes() });
}
export async function createRecipeHandler(req, res) {
  const body = parseOrThrow(createRecipeSchema, req.body);
  res.status(201).json({ data: await svc.createRecipe(body, req.user) });
}
export async function updateRecipeHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(updateRecipeSchema, req.body);
  res.json({ data: await svc.updateRecipe(id, body, req.user) });
}
export async function deleteRecipeHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  await svc.deleteRecipe(id, req.user);
  res.status(204).send();
}

// Reports & alerts
export async function getStockValuationHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const { storeId } = parseOrThrow(valuationQuerySchema, req.query);
  res.json({ data: await svc.getStockValuation(hotelId, storeId ?? null) });
}
export async function getExpiryAlertsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const { days } = parseOrThrow(expiryQuerySchema, req.query);
  res.json(await svc.getExpiryAlerts(hotelId, days));
}
export async function getReorderAlertsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  res.json({ data: await svc.getReorderAlerts(hotelId) });
}
