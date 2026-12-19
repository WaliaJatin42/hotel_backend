import { parseOrThrow } from '../../common/validation.js';
import {
  amenityIdParamSchema,
  createAmenitySchema,
  listAmenitiesQuerySchema,
  replaceAmenitiesSchema,
  updateAmenitySchema,
} from './amenities.schema.js';
import {
  createAmenity,
  deleteAmenity,
  listAmenities,
  replaceHotelAmenities,
  replaceRoomTypeAmenities,
  updateAmenity,
} from './amenities.service.js';
import { z } from 'zod';

const hotelParamSchema = z.strictObject({ hotelId: z.uuid() });
const roomTypeParamSchema = z.strictObject({ hotelId: z.uuid(), id: z.uuid() });

export async function listHandler(req, res) {
  const params = parseOrThrow(listAmenitiesQuerySchema, req.query);
  const amenities = await listAmenities(params);
  return res.json({ data: amenities });
}

export async function createHandler(req, res) {
  const data = parseOrThrow(createAmenitySchema, req.body);
  const amenity = await createAmenity(data, req.user);
  return res.status(201).json({ data: amenity });
}

export async function updateHandler(req, res) {
  const { id } = parseOrThrow(amenityIdParamSchema, req.params);
  const data = parseOrThrow(updateAmenitySchema, req.body);
  const amenity = await updateAmenity(id, data, req.user);
  return res.json({ data: amenity });
}

export async function deleteHandler(req, res) {
  const { id } = parseOrThrow(amenityIdParamSchema, req.params);
  await deleteAmenity(id, req.user);
  return res.status(204).send();
}

export async function replaceHotelAmenitiesHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelParamSchema, req.params);
  const { amenityIds } = parseOrThrow(replaceAmenitiesSchema, req.body);
  const amenities = await replaceHotelAmenities(hotelId, amenityIds, req.user);
  return res.json({ data: amenities });
}

export async function replaceRoomTypeAmenitiesHandler(req, res) {
  const { hotelId, id } = parseOrThrow(roomTypeParamSchema, req.params);
  const { amenityIds } = parseOrThrow(replaceAmenitiesSchema, req.body);
  const amenities = await replaceRoomTypeAmenities(hotelId, id, amenityIds, req.user);
  return res.json({ data: amenities });
}
