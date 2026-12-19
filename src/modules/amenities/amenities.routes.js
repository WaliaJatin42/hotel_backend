import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import {
  requireGlobalPermission,
  requirePermission,
} from '../../common/permissions.js';
import {
  createHandler,
  deleteHandler,
  listHandler,
  replaceHotelAmenitiesHandler,
  replaceRoomTypeAmenitiesHandler,
  updateHandler,
} from './amenities.controller.js';

const router = Router();

router.use(authenticate);

router.get('/', requirePermission('amenity.read'), listHandler);
router.post('/', requireGlobalPermission('amenity.create'), createHandler);
router.patch('/:id', requireGlobalPermission('amenity.edit'), updateHandler);
router.delete('/:id', requireGlobalPermission('amenity.delete'), deleteHandler);

export default router;

export const hotelAmenitiesRouter = Router({ mergeParams: true });
hotelAmenitiesRouter.use(authenticate);
hotelAmenitiesRouter.put('/', requirePermission('hotel.edit'), replaceHotelAmenitiesHandler);

export const roomTypeAmenitiesRouter = Router({ mergeParams: true });
roomTypeAmenitiesRouter.use(authenticate);
roomTypeAmenitiesRouter.put('/', requirePermission('room_type.edit'), replaceRoomTypeAmenitiesHandler);
