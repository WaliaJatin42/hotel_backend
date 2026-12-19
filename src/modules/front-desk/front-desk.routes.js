import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import {
  ackHandoverHandler,
  arrivalsHandler,
  availableRoomsHandler,
  checkInHandler,
  checkOutHandler,
  createHandoverHandler,
  createRequestHandler,
  deleteRequestHandler,
  departuresHandler,
  extendStayHandler,
  getStayHandler,
  inHouseHandler,
  issueKeysHandler,
  listHandoverHandler,
  listKeysHandler,
  listRequestsHandler,
  moveRoomHandler,
  revokeKeyHandler,
  roomRackHandler,
  shortenStayHandler,
  updateRequestHandler,
  walkInHandler,
} from './front-desk.controller.js';

export const frontDeskRouter = Router({ mergeParams: true });
frontDeskRouter.use(authenticate);
frontDeskRouter.get('/arrivals', requirePermission('front_desk.read'), arrivalsHandler);
frontDeskRouter.get('/departures', requirePermission('front_desk.read'), departuresHandler);
frontDeskRouter.get('/in-house', requirePermission('front_desk.read'), inHouseHandler);
frontDeskRouter.get('/room-rack', requirePermission('front_desk.read'), roomRackHandler);
frontDeskRouter.get('/available-rooms', requirePermission('front_desk.read'), availableRoomsHandler);

export const staysRouter = Router({ mergeParams: true });
staysRouter.use(authenticate);
staysRouter.post('/check-in', requirePermission('stay.check_in'), checkInHandler);
staysRouter.post('/walk-in', requirePermission('stay.check_in', 'reservation.create'), walkInHandler);
staysRouter.get('/:id', requirePermission('stay.read'), getStayHandler);
staysRouter.post('/:id/check-out', requirePermission('stay.check_out'), checkOutHandler);
staysRouter.post('/:id/move-room', requirePermission('stay.edit'), moveRoomHandler);
staysRouter.post('/:id/extend', requirePermission('stay.edit'), extendStayHandler);
staysRouter.post('/:id/shorten', requirePermission('stay.edit'), shortenStayHandler);
staysRouter.get('/:id/keys', requirePermission('key_card.read'), listKeysHandler);
staysRouter.post('/:id/keys', requirePermission('key_card.issue'), issueKeysHandler);

export const keysRouter = Router({ mergeParams: true });
keysRouter.use(authenticate);
keysRouter.post('/:id/revoke', requirePermission('key_card.revoke'), revokeKeyHandler);

export const guestRequestsRouter = Router({ mergeParams: true });
guestRequestsRouter.use(authenticate);
guestRequestsRouter.get('/', requirePermission('guest_request.read'), listRequestsHandler);
guestRequestsRouter.post('/', requirePermission('guest_request.create'), createRequestHandler);
guestRequestsRouter.patch('/:id', requirePermission('guest_request.edit'), updateRequestHandler);
guestRequestsRouter.delete('/:id', requirePermission('guest_request.delete'), deleteRequestHandler);

export const handoverNotesRouter = Router({ mergeParams: true });
handoverNotesRouter.use(authenticate);
handoverNotesRouter.get('/', requirePermission('front_desk.read'), listHandoverHandler);
handoverNotesRouter.post('/', requirePermission('front_desk.handover'), createHandoverHandler);
handoverNotesRouter.post('/:id/acknowledge', requirePermission('front_desk.handover'), ackHandoverHandler);
