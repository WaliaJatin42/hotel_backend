import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import {
  requireGlobalPermission,
  requirePermission,
} from '../../common/permissions.js';
import {
  addImageHandler,
  createHandler,
  deleteHandler,
  deleteImageHandler,
  getHandler,
  listHandler,
  listImagesHandler,
  updateHandler,
} from './hotels.controller.js';

const router = Router();

router.use(authenticate);

// Access filtering is done inside listHotels so hotel-scoped hotel.read holders can list their hotels.
router.get('/', listHandler);
router.post('/', requireGlobalPermission('hotel.create'), createHandler);
router.get('/:hotelId', requirePermission('hotel.read'), getHandler);
router.patch('/:hotelId', requirePermission('hotel.edit'), updateHandler);
router.delete('/:hotelId', requireGlobalPermission('hotel.delete'), deleteHandler);

router.get('/:hotelId/images', requirePermission('hotel.read'), listImagesHandler);
router.post('/:hotelId/images', requirePermission('hotel.edit'), addImageHandler);
router.delete('/:hotelId/images/:imageId', requirePermission('hotel.edit'), deleteImageHandler);

export default router;
