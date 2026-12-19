import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requireGlobalPermission } from '../../common/permissions.js';
import * as ctrl from './imports.controller.js';

const router = Router();
router.use(authenticate);
router.get('/templates/:entityType', requireGlobalPermission('import.read'), ctrl.getTemplateHandler);
router.post('/', requireGlobalPermission('import.create'), ctrl.createImportHandler);
router.get('/:id', requireGlobalPermission('import.read'), ctrl.getImportHandler);
router.get('/:id/errors', requireGlobalPermission('import.read'), ctrl.getImportErrorsHandler);
router.post('/:id/commit', requireGlobalPermission('import.run'), ctrl.commitImportHandler);
router.post('/:id/rollback', requireGlobalPermission('import.rollback'), ctrl.rollbackImportHandler);

export default router;
