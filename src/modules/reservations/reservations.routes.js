import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import {
  addRoomHandler,
  assignRoomHandler,
  cancelHandler,
  createHandler,
  createHoldHandler,
  getHandler,
  listEventsHandler,
  listHandler,
  modifyRoomHandler,
  releaseHoldHandler,
  updateHandler,
} from './reservations.controller.js';

export const holdsRouter = Router({ mergeParams: true });
holdsRouter.use(authenticate);
holdsRouter.post('/', requirePermission('reservation.create'), createHoldHandler);
holdsRouter.delete('/:id', requirePermission('reservation.create'), releaseHoldHandler);

export const reservationsRouter = Router({ mergeParams: true });
reservationsRouter.use(authenticate);
reservationsRouter.get('/', requirePermission('reservation.read'), listHandler);
reservationsRouter.post('/', requirePermission('reservation.create'), createHandler);
reservationsRouter.get('/:id', requirePermission('reservation.read'), getHandler);
reservationsRouter.patch('/:id', requirePermission('reservation.edit'), updateHandler);
reservationsRouter.post('/:id/cancel', requirePermission('reservation.cancel'), cancelHandler);
reservationsRouter.post('/:id/rooms', requirePermission('reservation.edit'), addRoomHandler);
reservationsRouter.patch('/:id/rooms/:roomId', requirePermission('reservation.edit'), modifyRoomHandler);
reservationsRouter.post('/:id/assign-room', requirePermission('reservation.edit'), assignRoomHandler);
reservationsRouter.get('/:id/events', requirePermission('reservation.read'), listEventsHandler);
