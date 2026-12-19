import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import {
  createPackageHandler,
  createPromotionHandler,
  deletePackageHandler,
  deletePromotionHandler,
  listPackagesHandler,
  listPromotionsHandler,
  updatePackageHandler,
  updatePromotionHandler,
} from './promotions.controller.js';

export const promotionsRouter = Router({ mergeParams: true });
promotionsRouter.use(authenticate);
promotionsRouter.get('/', requirePermission('promotion.read'), listPromotionsHandler);
promotionsRouter.post('/', requirePermission('promotion.create'), createPromotionHandler);
promotionsRouter.patch('/:id', requirePermission('promotion.edit'), updatePromotionHandler);
promotionsRouter.delete('/:id', requirePermission('promotion.delete'), deletePromotionHandler);

export const packagesRouter = Router({ mergeParams: true });
packagesRouter.use(authenticate);
packagesRouter.get('/', requirePermission('package.read'), listPackagesHandler);
packagesRouter.post('/', requirePermission('package.create'), createPackageHandler);
packagesRouter.patch('/:id', requirePermission('package.edit'), updatePackageHandler);
packagesRouter.delete('/:id', requirePermission('package.delete'), deletePackageHandler);
