import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import {
  bulkCreateHandler,
  createHandler,
  deleteHandler,
  getHandler,
  listHandler,
  updateHandler,
  updateStatusHandler,
} from './rooms.controller.js';

const router = Router({ mergeParams: true });

router.use(authenticate);

router.get('/', requirePermission('room.read'), listHandler);
router.post('/bulk', requirePermission('room.create'), bulkCreateHandler);
router.post('/', requirePermission('room.create'), createHandler);
router.get('/:id', requirePermission('room.read'), getHandler);
router.patch('/:id/status', requirePermission('room.edit'), updateStatusHandler);
router.patch('/:id', requirePermission('room.edit'), updateHandler);
router.delete('/:id', requirePermission('room.delete'), deleteHandler);

export default router;
