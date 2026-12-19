import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import {
  createBuildingHandler,
  createFloorHandler,
  deleteBuildingHandler,
  deleteFloorHandler,
  listBuildingsHandler,
  listFloorsHandler,
  updateBuildingHandler,
  updateFloorHandler,
} from './structure.controller.js';

export const buildingsRouter = Router({ mergeParams: true });
buildingsRouter.use(authenticate);
buildingsRouter.get('/', requirePermission('structure.read'), listBuildingsHandler);
buildingsRouter.post('/', requirePermission('structure.create'), createBuildingHandler);
buildingsRouter.patch('/:id', requirePermission('structure.edit'), updateBuildingHandler);
buildingsRouter.delete('/:id', requirePermission('structure.delete'), deleteBuildingHandler);

export const floorsRouter = Router({ mergeParams: true });
floorsRouter.use(authenticate);
floorsRouter.get('/', requirePermission('structure.read'), listFloorsHandler);
floorsRouter.post('/', requirePermission('structure.create'), createFloorHandler);
floorsRouter.patch('/:id', requirePermission('structure.edit'), updateFloorHandler);
floorsRouter.delete('/:id', requirePermission('structure.delete'), deleteFloorHandler);
