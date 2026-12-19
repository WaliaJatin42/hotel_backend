import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import {
  assignRolesHandler,
  createHandler,
  deleteHandler,
  getHandler,
  listHandler,
  updateHandler,
} from './users.controller.js';

const router = Router();

router.use(authenticate);

router.get('/', requirePermission('user.read'), listHandler);
router.get('/:id', requirePermission('user.read'), getHandler);
router.post('/', requirePermission('user.create'), createHandler);
router.patch('/:id', requirePermission('user.edit'), updateHandler);
router.put('/:id/roles', requirePermission('user.edit'), assignRolesHandler);
router.delete('/:id', requirePermission('user.delete'), deleteHandler);

export default router;
