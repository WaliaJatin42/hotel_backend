import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import { getHandler, replaceHandler } from './hotel-settings.controller.js';

const router = Router({ mergeParams: true });

router.use(authenticate);

router.get('/', requirePermission('hotel_settings.read'), getHandler);
router.put('/', requirePermission('hotel_settings.edit'), replaceHandler);

export default router;
