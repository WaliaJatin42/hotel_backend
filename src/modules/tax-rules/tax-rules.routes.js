import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import {
  createHandler,
  deleteHandler,
  listHandler,
  updateHandler,
} from './tax-rules.controller.js';

const router = Router({ mergeParams: true });

router.use(authenticate);

router.get('/', requirePermission('tax_rule.read'), listHandler);
router.post('/', requirePermission('tax_rule.create'), createHandler);
router.patch('/:id', requirePermission('tax_rule.edit'), updateHandler);
router.delete('/:id', requirePermission('tax_rule.delete'), deleteHandler);

export default router;
