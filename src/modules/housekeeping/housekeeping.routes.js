import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import {
  assignTasksHandler,
  boardHandler,
  createLinenItemHandler,
  createLinenMovementHandler,
  createLostFoundHandler,
  createRoomBlockHandler,
  createTaskHandler,
  finishTaskHandler,
  inspectTaskHandler,
  linenStockHandler,
  listLinenItemsHandler,
  listLostFoundHandler,
  listRoomBlocksHandler,
  listTasksHandler,
  minibarHandler,
  myTasksHandler,
  releaseRoomBlockHandler,
  startTaskHandler,
  updateLinenItemHandler,
  updateLostFoundHandler,
  updateRoomHkStateHandler,
  updateTaskHandler,
} from './housekeeping.controller.js';

export const housekeepingRouter = Router({ mergeParams: true });
housekeepingRouter.use(authenticate);
housekeepingRouter.get('/board', requirePermission('housekeeping.read'), boardHandler);

export const hkTasksRouter = Router({ mergeParams: true });
hkTasksRouter.use(authenticate);
hkTasksRouter.get('/', requirePermission('hk_task.read'), listTasksHandler);
hkTasksRouter.get('/mine', requirePermission('hk_task.update_own'), myTasksHandler);
hkTasksRouter.post('/', requirePermission('hk_task.create'), createTaskHandler);
hkTasksRouter.post('/assign', requirePermission('hk_task.assign'), assignTasksHandler);
hkTasksRouter.patch('/:id', requirePermission('hk_task.edit'), updateTaskHandler);
hkTasksRouter.post('/:id/start', requirePermission('hk_task.update_own'), startTaskHandler);
hkTasksRouter.post('/:id/finish', requirePermission('hk_task.update_own'), finishTaskHandler);
hkTasksRouter.post('/:id/inspect', requirePermission('hk_task.inspect'), inspectTaskHandler);

export const roomBlocksRouter = Router({ mergeParams: true });
roomBlocksRouter.use(authenticate);
roomBlocksRouter.get('/', requirePermission('room_block.read'), listRoomBlocksHandler);
roomBlocksRouter.post('/', requirePermission('room_block.create'), createRoomBlockHandler);
roomBlocksRouter.post('/:id/release', requirePermission('room_block.delete'), releaseRoomBlockHandler);

export const linenItemsRouter = Router({ mergeParams: true });
linenItemsRouter.use(authenticate);
linenItemsRouter.get('/', requirePermission('linen.read'), listLinenItemsHandler);
linenItemsRouter.post('/', requirePermission('linen.edit'), createLinenItemHandler);
linenItemsRouter.patch('/:id', requirePermission('linen.edit'), updateLinenItemHandler);

export const linenMovementsRouter = Router({ mergeParams: true });
linenMovementsRouter.use(authenticate);
linenMovementsRouter.post('/', requirePermission('linen.edit'), createLinenMovementHandler);

export const linenStockRouter = Router({ mergeParams: true });
linenStockRouter.use(authenticate);
linenStockRouter.get('/', requirePermission('linen.read'), linenStockHandler);

export const lostFoundRouter = Router({ mergeParams: true });
lostFoundRouter.use(authenticate);
lostFoundRouter.get('/', requirePermission('lost_found.read'), listLostFoundHandler);
lostFoundRouter.post('/', requirePermission('lost_found.create'), createLostFoundHandler);
lostFoundRouter.patch('/:id', requirePermission('lost_found.edit'), updateLostFoundHandler);

export const roomHkStateRouter = Router({ mergeParams: true });
roomHkStateRouter.use(authenticate);
roomHkStateRouter.patch('/:roomId/hk-state', requirePermission('hk_task.edit'), updateRoomHkStateHandler);
roomHkStateRouter.post('/:roomId/minibar', requirePermission('folio.charge'), minibarHandler);
