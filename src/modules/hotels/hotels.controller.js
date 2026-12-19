import { parseOrThrow } from '../../common/validation.js';
import {
  createHotelSchema,
  createImageSchema,
  deleteHotelQuerySchema,
  hotelIdParamSchema,
  imageIdParamSchema,
  listHotelsQuerySchema,
  listImagesQuerySchema,
  updateHotelSchema,
} from './hotels.schema.js';
import {
  addHotelImage,
  createHotel,
  deleteHotel,
  deleteHotelImage,
  getHotelById,
  listHotelImages,
  listHotels,
  updateHotel,
} from './hotels.service.js';

export async function listHandler(req, res) {
  const queryParams = parseOrThrow(listHotelsQuerySchema, req.query);
  const result = await listHotels(req.user, queryParams);
  return res.json(result);
}

export async function getHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const hotel = await getHotelById(hotelId);
  return res.json({ data: hotel });
}

export async function createHandler(req, res) {
  const data = parseOrThrow(createHotelSchema, req.body);
  const hotel = await createHotel(data, req.user);
  return res.status(201).json({ data: hotel });
}

export async function updateHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const data = parseOrThrow(updateHotelSchema, req.body);
  const hotel = await updateHotel(hotelId, data, req.user);
  return res.json({ data: hotel });
}

export async function deleteHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const { force } = parseOrThrow(deleteHotelQuerySchema, req.query);
  await deleteHotel(hotelId, req.user, { force: force === 'true' });
  return res.status(204).send();
}

export async function listImagesHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const { room_type_id } = parseOrThrow(listImagesQuerySchema, req.query);
  const images = await listHotelImages(hotelId, room_type_id ?? null);
  return res.json({ data: images });
}

export async function addImageHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const data = parseOrThrow(createImageSchema, req.body);
  const image = await addHotelImage(hotelId, data, req.user);
  return res.status(201).json({ data: image });
}

export async function deleteImageHandler(req, res) {
  const { hotelId, imageId } = parseOrThrow(imageIdParamSchema, req.params);
  await deleteHotelImage(hotelId, imageId, req.user);
  return res.status(204).send();
}
