import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requireGlobalPermission, requirePermission } from '../../common/permissions.js';
import * as ctrl from './procurement.controller.js';

export const stockItemsRouter = Router();
stockItemsRouter.use(authenticate);
stockItemsRouter.get('/', requireGlobalPermission('stock_item.read'), ctrl.listStockItemsHandler);
stockItemsRouter.post('/', requireGlobalPermission('stock_item.create'), ctrl.createStockItemHandler);
stockItemsRouter.get('/:id', requireGlobalPermission('stock_item.read'), ctrl.getStockItemHandler);
stockItemsRouter.patch('/:id', requireGlobalPermission('stock_item.edit'), ctrl.updateStockItemHandler);
stockItemsRouter.delete('/:id', requireGlobalPermission('stock_item.delete'), ctrl.deleteStockItemHandler);
stockItemsRouter.put('/:id/conversions', requireGlobalPermission('stock_item.edit'), ctrl.setItemConversionsHandler);
stockItemsRouter.put('/:id/suppliers', requireGlobalPermission('stock_item.edit'), ctrl.upsertSupplierItemHandler);

export const recipesRouter = Router();
recipesRouter.use(authenticate);
recipesRouter.get('/', requireGlobalPermission('recipe.read'), ctrl.listRecipesHandler);
recipesRouter.post('/', requireGlobalPermission('recipe.create'), ctrl.createRecipeHandler);
recipesRouter.patch('/:id', requireGlobalPermission('recipe.edit'), ctrl.updateRecipeHandler);
recipesRouter.delete('/:id', requireGlobalPermission('recipe.delete'), ctrl.deleteRecipeHandler);

export const storesRouter = Router({ mergeParams: true });
storesRouter.use(authenticate);
storesRouter.get('/', requirePermission('store.read'), ctrl.listStoresHandler);
storesRouter.post('/', requirePermission('store.create'), ctrl.createStoreHandler);
storesRouter.patch('/:id', requirePermission('store.edit'), ctrl.updateStoreHandler);
storesRouter.put('/:id/reorder-levels', requirePermission('store.edit'), ctrl.setReorderLevelsHandler);

export const stockLevelsRouter = Router({ mergeParams: true });
stockLevelsRouter.use(authenticate);
stockLevelsRouter.get('/', requirePermission('stock.read'), ctrl.listStockLevelsHandler);

export const stockMovementsRouter = Router({ mergeParams: true });
stockMovementsRouter.use(authenticate);
stockMovementsRouter.get('/', requirePermission('stock.read'), ctrl.listStockMovementsHandler);

export const stockOpsRouter = Router({ mergeParams: true });
stockOpsRouter.use(authenticate);
stockOpsRouter.post('/issue', requirePermission('stock.issue'), ctrl.issueStockHandler);
stockOpsRouter.post('/adjust', requirePermission('stock.adjust'), ctrl.adjustStockHandler);
stockOpsRouter.post('/transfers', requirePermission('stock.transfer'), ctrl.createTransferHandler);
stockOpsRouter.post('/transfers/:id/receive', requirePermission('stock.transfer'), ctrl.receiveTransferHandler);
stockOpsRouter.get('/alerts/reorder', requirePermission('stock.read'), ctrl.getReorderAlertsHandler);
stockOpsRouter.get('/alerts/expiry', requirePermission('stock.read'), ctrl.getExpiryAlertsHandler);

export const stockCountsRouter = Router({ mergeParams: true });
stockCountsRouter.use(authenticate);
stockCountsRouter.get('/', requirePermission('stock.read'), ctrl.listStockCountsHandler);
stockCountsRouter.post('/', requirePermission('stock.count'), ctrl.createStockCountHandler);
stockCountsRouter.put('/:id/lines', requirePermission('stock.count'), ctrl.enterStockCountLinesHandler);
stockCountsRouter.post('/:id/post', requirePermission('stock.adjust'), ctrl.postStockCountHandler);

export const requisitionsRouter = Router({ mergeParams: true });
requisitionsRouter.use(authenticate);
requisitionsRouter.get('/', requirePermission('purchase_requisition.read'), ctrl.listRequisitionsHandler);
requisitionsRouter.post('/', requirePermission('purchase_requisition.create'), ctrl.createRequisitionHandler);
requisitionsRouter.patch('/:id', requirePermission('purchase_requisition.edit'), ctrl.updateRequisitionHandler);
requisitionsRouter.post('/:id/approve', requirePermission('purchase_requisition.approve'), ctrl.approveRequisitionHandler);

export const purchaseOrdersRouter = Router({ mergeParams: true });
purchaseOrdersRouter.use(authenticate);
purchaseOrdersRouter.get('/', requirePermission('purchase_order.read'), ctrl.listPosHandler);
purchaseOrdersRouter.post('/', requirePermission('purchase_order.create'), ctrl.createPoHandler);
purchaseOrdersRouter.get('/:id', requirePermission('purchase_order.read'), ctrl.getPoHandler);
purchaseOrdersRouter.patch('/:id', requirePermission('purchase_order.edit'), ctrl.updatePoHandler);
purchaseOrdersRouter.post('/:id/approve', requirePermission('purchase_order.approve'), ctrl.approvePoHandler);
purchaseOrdersRouter.post('/:id/send', requirePermission('purchase_order.send'), ctrl.sendPoHandler);
purchaseOrdersRouter.post('/:id/cancel', requirePermission('purchase_order.cancel'), ctrl.cancelPoHandler);

export const goodsReceiptsRouter = Router({ mergeParams: true });
goodsReceiptsRouter.use(authenticate);
goodsReceiptsRouter.post('/', requirePermission('goods_receipt.create'), ctrl.createGrnHandler);

export const stockReportsRouter = Router({ mergeParams: true });
stockReportsRouter.use(authenticate);
stockReportsRouter.get('/stock-valuation', requirePermission('stock.read'), ctrl.getStockValuationHandler);
