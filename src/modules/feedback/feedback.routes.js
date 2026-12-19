import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import {
  createHandler,
  listHandler,
  updateHandler,
} from './feedback.controller.js';

const router = Router({ mergeParams: true });

router.use(authenticate);

router.get('/', requirePermission('guest_feedback.read'), listHandler);
router.post('/', requirePermission('guest_feedback.create'), createHandler);
router.patch('/:id', requirePermission('guest_feedback.edit'), updateHandler);

export default router;
