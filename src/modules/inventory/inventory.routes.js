import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import {
  bulkUpdateHandler,
  generateHandler,
  listHandler,
} from './inventory.controller.js';

const router = Router({ mergeParams: true });

router.use(authenticate);

router.get('/', requirePermission('inventory.read'), listHandler);
router.post('/generate', requirePermission('inventory.edit'), generateHandler);
router.patch('/', requirePermission('inventory.edit'), bulkUpdateHandler);

export default router;
