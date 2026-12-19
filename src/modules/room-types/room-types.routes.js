import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import { roomTypeAmenitiesRouter } from '../amenities/amenities.routes.js';
import {
  createHandler,
  deleteHandler,
  getHandler,
  listHandler,
  updateHandler,
} from './room-types.controller.js';

const router = Router({ mergeParams: true });

router.use(authenticate);

router.get('/', requirePermission('room_type.read'), listHandler);
router.post('/', requirePermission('room_type.create'), createHandler);
router.get('/:id', requirePermission('room_type.read'), getHandler);
router.patch('/:id', requirePermission('room_type.edit'), updateHandler);
router.delete('/:id', requirePermission('room_type.delete'), deleteHandler);
router.use('/:id/amenities', roomTypeAmenitiesRouter);

export default router;
