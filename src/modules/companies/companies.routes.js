import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import {
  createHandler,
  deleteHandler,
  listHandler,
  updateHandler,
} from './companies.controller.js';

const router = Router();

router.use(authenticate);

router.get('/', requirePermission('company.read'), listHandler);
router.post('/', requirePermission('company.create'), createHandler);
router.patch('/:id', requirePermission('company.edit'), updateHandler);
router.delete('/:id', requirePermission('company.delete'), deleteHandler);

export default router;
