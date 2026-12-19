import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requireGlobalPermission, requirePermission } from '../../common/permissions.js';
import * as ctrl from './settings.controller.js';

export const settingsAdminRouter = Router();
settingsAdminRouter.use(authenticate);
settingsAdminRouter.get('/registry', requireGlobalPermission('setting.read'), ctrl.getRegistryHandler);
settingsAdminRouter.get('/group', requireGlobalPermission('setting.read'), ctrl.getGroupSettingsHandler);
settingsAdminRouter.put('/group', requireGlobalPermission('setting.edit'), ctrl.putGroupSettingHandler);

export const hotelConfigRouter = Router({ mergeParams: true });
hotelConfigRouter.use(authenticate);
hotelConfigRouter.get('/history', requirePermission('setting.read'), ctrl.getHistoryHandler);
hotelConfigRouter.get('/', requirePermission('setting.read'), ctrl.getHotelConfigHandler);
hotelConfigRouter.put('/', requirePermission('setting.edit'), ctrl.putHotelConfigHandler);
hotelConfigRouter.delete('/:key', requirePermission('setting.edit'), ctrl.revertHotelConfigHandler);

export const numberingRouter = Router({ mergeParams: true });
numberingRouter.use(authenticate);
numberingRouter.get('/', requirePermission('numbering.read'), ctrl.listNumberingHandler);
numberingRouter.put('/', requirePermission('numbering.edit'), ctrl.putNumberingHandler);

export const featureFlagsRouter = Router();
featureFlagsRouter.use(authenticate);
featureFlagsRouter.get('/', requireGlobalPermission('feature_flag.read'), ctrl.listFeatureFlagsHandler);
featureFlagsRouter.put('/', requireGlobalPermission('feature_flag.edit'), ctrl.putFeatureFlagHandler);
