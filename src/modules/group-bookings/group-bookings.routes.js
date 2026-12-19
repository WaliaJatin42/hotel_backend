import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import {
  createHandler,
  deleteHandler,
  getHandler,
  listHandler,
  releaseHandler,
  replaceBlocksHandler,
  updateHandler,
} from './group-bookings.controller.js';

const router = Router({ mergeParams: true });

router.use(authenticate);

router.get('/', requirePermission('group_booking.read'), listHandler);
router.post('/', requirePermission('group_booking.create'), createHandler);
router.get('/:id', requirePermission('group_booking.read'), getHandler);
router.patch('/:id', requirePermission('group_booking.edit'), updateHandler);
router.put('/:id/blocks', requirePermission('group_booking.edit'), replaceBlocksHandler);
router.post('/:id/release', requirePermission('group_booking.edit'), releaseHandler);
router.delete('/:id', requirePermission('group_booking.delete'), deleteHandler);

export default router;
