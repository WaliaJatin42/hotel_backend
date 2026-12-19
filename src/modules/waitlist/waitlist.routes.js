import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import {
  createHandler,
  deleteHandler,
  listHandler,
  updateHandler,
} from './waitlist.controller.js';

const router = Router({ mergeParams: true });

router.use(authenticate);

router.get('/', requirePermission('waitlist.read'), listHandler);
router.post('/', requirePermission('waitlist.create'), createHandler);
router.patch('/:id', requirePermission('waitlist.edit'), updateHandler);
router.delete('/:id', requirePermission('waitlist.delete'), deleteHandler);

export default router;
