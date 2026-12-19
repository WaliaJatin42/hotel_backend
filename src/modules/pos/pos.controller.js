import { parseOrThrow, UUID_REGEX } from '../../common/validation.js';
import { AppError } from '../../common/errors.js';
import {
  addOrderItemSchema,
  chargeToRoomSchema,
  createBanquetEventSchema,
  createBanquetHallSchema,
  createDiningTableSchema,
  createMenuCategorySchema,
  createMenuItemSchema,
  createModifierGroupSchema,
  createModifierSchema,
  createOrderSchema,
  createOutletSchema,
  createStationSchema,
  createTableReservationSchema,
  discountOrderSchema,
  hotelIdParamSchema,
  hotelItemParamSchema,
  listBanquetEventsQuerySchema,
  listKotsQuerySchema,
  listOrdersQuerySchema,
  listTableReservationsQuerySchema,
  orderItemParamSchema,
  outletItemParamSchema,
  setItemModifierGroupsSchema,
  settleOrderSchema,
  splitOrderSchema,
  transferTableSchema,
  updateBanquetEventSchema,
  updateBanquetHallSchema,
  updateDiningTableSchema,
  updateKotSchema,
  updateMenuItemSchema,
  updateOrderItemSchema,
  updateOutletSchema,
  updateTableReservationSchema,
  voidOrderItemSchema,
} from './pos.schema.js';
import * as svc from './pos.service.js';

// Outlets
export async function listOutletsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  res.json({ data: await svc.listOutlets(hotelId) });
}
export async function createOutletHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createOutletSchema, req.body);
  res.status(201).json({ data: await svc.createOutlet(hotelId, body, req.user) });
}
export async function updateOutletHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(updateOutletSchema, req.body);
  res.json({ data: await svc.updateOutlet(hotelId, id, body, req.user) });
}

// Stations
export async function listStationsHandler(req, res) {
  const { hotelId, outletId } = parseOrThrow(outletItemParamSchema, req.params);
  res.json({ data: await svc.listStations(hotelId, outletId) });
}
export async function createStationHandler(req, res) {
  const { hotelId, outletId } = parseOrThrow(outletItemParamSchema, req.params);
  const body = parseOrThrow(createStationSchema, req.body);
  res.status(201).json({ data: await svc.createStation(hotelId, outletId, body, req.user) });
}

// Menu
export async function getOutletMenuHandler(req, res) {
  const { hotelId, outletId } = parseOrThrow(outletItemParamSchema, req.params);
  res.json({ data: await svc.getOutletMenu(hotelId, outletId) });
}
export async function createMenuCategoryHandler(req, res) {
  const { hotelId, outletId } = parseOrThrow(outletItemParamSchema, req.params);
  const body = parseOrThrow(createMenuCategorySchema, req.body);
  res.status(201).json({ data: await svc.createMenuCategory(hotelId, outletId, body, req.user) });
}
export async function createMenuItemHandler(req, res) {
  const { hotelId, outletId } = parseOrThrow(outletItemParamSchema, req.params);
  const body = parseOrThrow(createMenuItemSchema, req.body);
  res.status(201).json({ data: await svc.createMenuItem(hotelId, outletId, body, req.user) });
}
function assertUuid(value, label = 'id') {
  if (!UUID_REGEX.test(value)) {
    throw new AppError(400, `Invalid ${label}`);
  }
}

export async function updateMenuItemHandler(req, res) {
  const { hotelId, outletId, itemId } = req.params;
  parseOrThrow(outletItemParamSchema, { hotelId, outletId });
  assertUuid(itemId, 'itemId');
  const body = parseOrThrow(updateMenuItemSchema, req.body);
  res.json({ data: await svc.updateMenuItem(hotelId, outletId, itemId, body, req.user) });
}
export async function deleteMenuItemHandler(req, res) {
  const { hotelId, outletId, itemId } = req.params;
  parseOrThrow(outletItemParamSchema, { hotelId, outletId });
  assertUuid(itemId, 'itemId');
  await svc.deleteMenuItem(hotelId, outletId, itemId, req.user);
  res.status(204).send();
}
export async function createModifierGroupHandler(req, res) {
  const { hotelId, outletId } = parseOrThrow(outletItemParamSchema, req.params);
  const body = parseOrThrow(createModifierGroupSchema, req.body);
  res.status(201).json({ data: await svc.createModifierGroup(hotelId, outletId, body, req.user) });
}
export async function createModifierHandler(req, res) {
  const { hotelId, outletId, groupId } = req.params;
  parseOrThrow(outletItemParamSchema, { hotelId, outletId });
  assertUuid(groupId, 'groupId');
  const body = parseOrThrow(createModifierSchema, req.body);
  res.status(201).json({ data: await svc.createModifier(hotelId, outletId, groupId, body, req.user) });
}
export async function setItemModifierGroupsHandler(req, res) {
  const { hotelId, outletId, itemId } = req.params;
  parseOrThrow(outletItemParamSchema, { hotelId, outletId });
  assertUuid(itemId, 'itemId');
  const { group_ids } = parseOrThrow(setItemModifierGroupsSchema, req.body);
  res.json({ data: await svc.setItemModifierGroups(hotelId, outletId, itemId, group_ids, req.user) });
}

// Tables
export async function listTablesHandler(req, res) {
  const { hotelId, outletId } = parseOrThrow(outletItemParamSchema, req.params);
  res.json({ data: await svc.listTables(hotelId, outletId) });
}
export async function createTableHandler(req, res) {
  const { hotelId, outletId } = parseOrThrow(outletItemParamSchema, req.params);
  const body = parseOrThrow(createDiningTableSchema, req.body);
  res.status(201).json({ data: await svc.createTable(hotelId, outletId, body, req.user) });
}
export async function updateTableHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(updateDiningTableSchema, req.body);
  res.json({ data: await svc.updateTable(hotelId, id, body, req.user) });
}

// POS Orders
export async function listOrdersHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const q = parseOrThrow(listOrdersQuerySchema, req.query);
  res.json({ data: await svc.listOrders(hotelId, q) });
}
export async function getOrderHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  res.json({ data: await svc.getOrderById(hotelId, id) });
}
export async function createOrderHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createOrderSchema, req.body);
  res.status(201).json({ data: await svc.createOrder(hotelId, body, req.user) });
}
export async function addOrderItemHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(addOrderItemSchema, req.body);
  res.status(201).json({ data: await svc.addOrderItem(hotelId, id, body, req.user) });
}
export async function updateOrderItemHandler(req, res) {
  const { hotelId, id, itemId } = parseOrThrow(orderItemParamSchema, req.params);
  const body = parseOrThrow(updateOrderItemSchema, req.body);
  res.json({ data: await svc.updateOrderItem(hotelId, id, itemId, body, req.user) });
}
export async function sendOrderToKitchenHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  res.json({ data: await svc.sendOrderToKitchen(hotelId, id, req.user) });
}
export async function voidOrderItemHandler(req, res) {
  const { hotelId, id, itemId } = parseOrThrow(orderItemParamSchema, req.params);
  const body = parseOrThrow(voidOrderItemSchema, req.body);
  res.json({ data: await svc.voidOrderItem(hotelId, id, itemId, body, req.user) });
}
export async function applyDiscountHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(discountOrderSchema, req.body);
  res.json({ data: await svc.applyDiscount(hotelId, id, body, req.user) });
}
export async function generateBillHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  res.json({ data: await svc.generateBill(hotelId, id, req.user) });
}
export async function settleOrderHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(settleOrderSchema, req.body);
  res.json({ data: await svc.settleOrder(hotelId, id, body, req.user) });
}
export async function chargeOrderToRoomHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(chargeToRoomSchema, req.body);
  res.json({ data: await svc.chargeOrderToRoom(hotelId, id, body, req.user) });
}
export async function splitOrderHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(splitOrderSchema, req.body);
  res.status(201).json({ data: await svc.splitOrder(hotelId, id, body, req.user) });
}
export async function transferOrderTableHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(transferTableSchema, req.body);
  res.json({ data: await svc.transferOrderTable(hotelId, id, body, req.user) });
}

// Kitchen KOTs
export async function listKotsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const q = parseOrThrow(listKotsQuerySchema, req.query);
  res.json({ data: await svc.listKots(hotelId, q) });
}
export async function updateKotStatusHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(updateKotSchema, req.body);
  res.json({ data: await svc.updateKotStatus(hotelId, id, body, req.user) });
}

// Table Reservations
export async function listTableReservationsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const q = parseOrThrow(listTableReservationsQuerySchema, req.query);
  res.json({ data: await svc.listTableReservations(hotelId, q) });
}
export async function createTableReservationHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createTableReservationSchema, req.body);
  res.status(201).json({ data: await svc.createTableReservation(hotelId, body, req.user) });
}
export async function updateTableReservationHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(updateTableReservationSchema, req.body);
  res.json({ data: await svc.updateTableReservation(hotelId, id, body, req.user) });
}
export async function deleteTableReservationHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  await svc.deleteTableReservation(hotelId, id, req.user);
  res.status(204).send();
}

// Banquet Halls & Events
export async function listBanquetHallsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  res.json({ data: await svc.listBanquetHalls(hotelId) });
}
export async function createBanquetHallHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createBanquetHallSchema, req.body);
  res.status(201).json({ data: await svc.createBanquetHall(hotelId, body, req.user) });
}
export async function updateBanquetHallHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(updateBanquetHallSchema, req.body);
  res.json({ data: await svc.updateBanquetHall(hotelId, id, body, req.user) });
}
export async function deleteBanquetHallHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  await svc.deleteBanquetHall(hotelId, id, req.user);
  res.status(204).send();
}
export async function listBanquetEventsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const q = parseOrThrow(listBanquetEventsQuerySchema, req.query);
  res.json({ data: await svc.listBanquetEvents(hotelId, q) });
}
export async function createBanquetEventHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createBanquetEventSchema, req.body);
  res.status(201).json({ data: await svc.createBanquetEvent(hotelId, body, req.user) });
}
export async function updateBanquetEventHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(updateBanquetEventSchema, req.body);
  res.json({ data: await svc.updateBanquetEvent(hotelId, id, body, req.user) });
}
export async function deleteBanquetEventHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  await svc.deleteBanquetEvent(hotelId, id, req.user);
  res.status(204).send();
}
