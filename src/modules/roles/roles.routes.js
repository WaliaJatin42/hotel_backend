import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import {
  createHandler,
  deleteHandler,
  getHandler,
  listHandler,
  replacePermissionsHandler,
  updateHandler,
} from './roles.controller.js';

const router = Router();

router.use(authenticate);

router.get('/', requirePermission('role.read'), listHandler);
router.get('/:id', requirePermission('role.read'), getHandler);
router.post('/', requirePermission('role.create'), createHandler);
router.patch('/:id', requirePermission('role.edit'), updateHandler);
router.put('/:id/permissions', requirePermission('role.edit'), replacePermissionsHandler);
router.delete('/:id', requirePermission('role.delete'), deleteHandler);

export default router;
