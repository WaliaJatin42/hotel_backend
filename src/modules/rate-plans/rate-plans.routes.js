import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import {
  createHandler,
  deleteHandler,
  getHandler,
  listHandler,
  replaceRoomTypesHandler,
  updateHandler,
} from './rate-plans.controller.js';

const router = Router({ mergeParams: true });

router.use(authenticate);

router.get('/', requirePermission('rate_plan.read'), listHandler);
router.post('/', requirePermission('rate_plan.create'), createHandler);
router.get('/:id', requirePermission('rate_plan.read'), getHandler);
router.patch('/:id', requirePermission('rate_plan.edit'), updateHandler);
router.put('/:id/room-types', requirePermission('rate_plan.edit'), replaceRoomTypesHandler);
router.delete('/:id', requirePermission('rate_plan.delete'), deleteHandler);

export default router;
