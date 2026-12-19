import { parseOrThrow } from '../../common/validation.js';
import {
  createRoomTypeSchema,
  hotelIdParamSchema,
  roomTypeIdParamSchema,
  updateRoomTypeSchema,
} from './room-types.schema.js';
import {
  createRoomType,
  deleteRoomType,
  getRoomTypeById,
  listRoomTypes,
  updateRoomType,
} from './room-types.service.js';

export async function listHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const data = await listRoomTypes(hotelId);
  return res.json({ data });
}

export async function getHandler(req, res) {
  const { hotelId, id } = parseOrThrow(roomTypeIdParamSchema, req.params);
  const data = await getRoomTypeById(hotelId, id);
  return res.json({ data });
}

export async function createHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createRoomTypeSchema, req.body);
  const data = await createRoomType(hotelId, body, req.user);
  return res.status(201).json({ data });
}

export async function updateHandler(req, res) {
  const { hotelId, id } = parseOrThrow(roomTypeIdParamSchema, req.params);
  const body = parseOrThrow(updateRoomTypeSchema, req.body);
  const data = await updateRoomType(hotelId, id, body, req.user);
  return res.json({ data });
}

export async function deleteHandler(req, res) {
  const { hotelId, id } = parseOrThrow(roomTypeIdParamSchema, req.params);
  await deleteRoomType(hotelId, id, req.user);
  return res.status(204).send();
}
