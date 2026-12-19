import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import * as ctrl from './pos.controller.js';

export const outletsRouter = Router({ mergeParams: true });
outletsRouter.use(authenticate);
outletsRouter.get('/', requirePermission('outlet.read'), ctrl.listOutletsHandler);
outletsRouter.post('/', requirePermission('outlet.create'), ctrl.createOutletHandler);
outletsRouter.patch('/:id', requirePermission('outlet.edit'), ctrl.updateOutletHandler);

// Stations
outletsRouter.get('/:outletId/stations', requirePermission('outlet.read'), ctrl.listStationsHandler);
outletsRouter.post('/:outletId/stations', requirePermission('outlet.edit'), ctrl.createStationHandler);

// Menu
outletsRouter.get('/:outletId/menu', requirePermission('menu.read'), ctrl.getOutletMenuHandler);
outletsRouter.post('/:outletId/categories', requirePermission('menu.create'), ctrl.createMenuCategoryHandler);
outletsRouter.post('/:outletId/menu-items', requirePermission('menu.create'), ctrl.createMenuItemHandler);
outletsRouter.patch('/:outletId/menu-items/:itemId', requirePermission('menu.edit'), ctrl.updateMenuItemHandler);
outletsRouter.delete('/:outletId/menu-items/:itemId', requirePermission('menu.delete'), ctrl.deleteMenuItemHandler);
outletsRouter.put('/:outletId/menu-items/:itemId/modifier-groups', requirePermission('menu.edit'), ctrl.setItemModifierGroupsHandler);
outletsRouter.post('/:outletId/modifier-groups', requirePermission('menu.create'), ctrl.createModifierGroupHandler);
outletsRouter.post('/:outletId/modifier-groups/:groupId/modifiers', requirePermission('menu.create'), ctrl.createModifierHandler);

// Dining tables
outletsRouter.get('/:outletId/tables', requirePermission('dining_table.read'), ctrl.listTablesHandler);
outletsRouter.post('/:outletId/tables', requirePermission('dining_table.edit'), ctrl.createTableHandler);

export const diningTablesRouter = Router({ mergeParams: true });
diningTablesRouter.use(authenticate);
diningTablesRouter.patch('/:id', requirePermission('dining_table.edit'), ctrl.updateTableHandler);

export const posOrdersRouter = Router({ mergeParams: true });
posOrdersRouter.use(authenticate);
posOrdersRouter.get('/', requirePermission('pos_order.read'), ctrl.listOrdersHandler);
posOrdersRouter.post('/', requirePermission('pos_order.create'), ctrl.createOrderHandler);
posOrdersRouter.get('/:id', requirePermission('pos_order.read'), ctrl.getOrderHandler);
posOrdersRouter.post('/:id/items', requirePermission('pos_order.edit'), ctrl.addOrderItemHandler);
posOrdersRouter.patch('/:id/items/:itemId', requirePermission('pos_order.edit'), ctrl.updateOrderItemHandler);
posOrdersRouter.post('/:id/send', requirePermission('pos_order.edit'), ctrl.sendOrderToKitchenHandler);
posOrdersRouter.post('/:id/items/:itemId/void', requirePermission('pos_order.void'), ctrl.voidOrderItemHandler);
posOrdersRouter.post('/:id/discount', requirePermission('pos_order.discount'), ctrl.applyDiscountHandler);
posOrdersRouter.post('/:id/bill', requirePermission('pos_order.read'), ctrl.generateBillHandler);
posOrdersRouter.post('/:id/settle', requirePermission('pos_order.settle'), ctrl.settleOrderHandler);
posOrdersRouter.post('/:id/charge-to-room', requirePermission('pos_order.charge_to_room'), ctrl.chargeOrderToRoomHandler);
posOrdersRouter.post('/:id/split', requirePermission('pos_order.edit'), ctrl.splitOrderHandler);
posOrdersRouter.post('/:id/transfer-table', requirePermission('pos_order.edit'), ctrl.transferOrderTableHandler);

export const kitchenKotsRouter = Router({ mergeParams: true });
kitchenKotsRouter.use(authenticate);
kitchenKotsRouter.get('/', requirePermission('kitchen.read'), ctrl.listKotsHandler);
kitchenKotsRouter.patch('/:id', requirePermission('kitchen.update'), ctrl.updateKotStatusHandler);

export const tableReservationsRouter = Router({ mergeParams: true });
tableReservationsRouter.use(authenticate);
tableReservationsRouter.get('/', requirePermission('table_reservation.read'), ctrl.listTableReservationsHandler);
tableReservationsRouter.post('/', requirePermission('table_reservation.create'), ctrl.createTableReservationHandler);
tableReservationsRouter.patch('/:id', requirePermission('table_reservation.edit'), ctrl.updateTableReservationHandler);
tableReservationsRouter.delete('/:id', requirePermission('table_reservation.delete'), ctrl.deleteTableReservationHandler);

export const banquetHallsRouter = Router({ mergeParams: true });
banquetHallsRouter.use(authenticate);
banquetHallsRouter.get('/', requirePermission('banquet.read'), ctrl.listBanquetHallsHandler);
banquetHallsRouter.post('/', requirePermission('banquet.create'), ctrl.createBanquetHallHandler);
banquetHallsRouter.patch('/:id', requirePermission('banquet.edit'), ctrl.updateBanquetHallHandler);
banquetHallsRouter.delete('/:id', requirePermission('banquet.delete'), ctrl.deleteBanquetHallHandler);

export const banquetEventsRouter = Router({ mergeParams: true });
banquetEventsRouter.use(authenticate);
banquetEventsRouter.get('/', requirePermission('banquet.read'), ctrl.listBanquetEventsHandler);
banquetEventsRouter.post('/', requirePermission('banquet.create'), ctrl.createBanquetEventHandler);
banquetEventsRouter.patch('/:id', requirePermission('banquet.edit'), ctrl.updateBanquetEventHandler);
banquetEventsRouter.delete('/:id', requirePermission('banquet.delete'), ctrl.deleteBanquetEventHandler);
