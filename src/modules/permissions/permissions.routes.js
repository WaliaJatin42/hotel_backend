import { Router } from 'express';
import { authenticate, requireSuperAdmin } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import {
  createHandler,
  deleteHandler,
  listHandler,
  updateHandler,
} from './permissions.controller.js';

const router = Router();

router.use(authenticate);

router.get('/', requirePermission('role.read'), listHandler);
router.post('/', requireSuperAdmin, createHandler);
router.patch('/:id', requireSuperAdmin, updateHandler);
router.delete('/:id', requireSuperAdmin, deleteHandler);

export default router;
