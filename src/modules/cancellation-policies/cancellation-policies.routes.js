import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import {
  createHandler,
  deleteHandler,
  listHandler,
  updateHandler,
} from './cancellation-policies.controller.js';

const router = Router({ mergeParams: true });

router.use(authenticate);

router.get('/', requirePermission('cancellation_policy.read'), listHandler);
router.post('/', requirePermission('cancellation_policy.create'), createHandler);
router.patch('/:id', requirePermission('cancellation_policy.edit'), updateHandler);
router.delete('/:id', requirePermission('cancellation_policy.delete'), deleteHandler);

export default router;
