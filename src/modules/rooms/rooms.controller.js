import { parseOrThrow } from '../../common/validation.js';
import {
  bulkCreateRoomsSchema,
  createRoomSchema,
  hotelIdParamSchema,
  listRoomsQuerySchema,
  roomIdParamSchema,
  updateRoomSchema,
  updateRoomStatusSchema,
} from './rooms.schema.js';
import {
  bulkCreateRooms,
  createRoom,
  deleteRoom,
  getRoomById,
  listRooms,
  updateRoom,
  updateRoomStatus,
} from './rooms.service.js';

export async function listHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const filters = parseOrThrow(listRoomsQuerySchema, req.query);
  const result = await listRooms(hotelId, filters);
  return res.json(result);
}

export async function getHandler(req, res) {
  const { hotelId, id } = parseOrThrow(roomIdParamSchema, req.params);
  const data = await getRoomById(hotelId, id);
  return res.json({ data });
}

export async function createHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createRoomSchema, req.body);
  const data = await createRoom(hotelId, body, req.user);
  return res.status(201).json({ data });
}

export async function bulkCreateHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(bulkCreateRoomsSchema, req.body);
  const data = await bulkCreateRooms(hotelId, body, req.user);
  return res.status(201).json({ data, count: data.length });
}

export async function updateHandler(req, res) {
  const { hotelId, id } = parseOrThrow(roomIdParamSchema, req.params);
  const body = parseOrThrow(updateRoomSchema, req.body);
  const data = await updateRoom(hotelId, id, body, req.user);
  return res.json({ data });
}

export async function updateStatusHandler(req, res) {
  const { hotelId, id } = parseOrThrow(roomIdParamSchema, req.params);
  const body = parseOrThrow(updateRoomStatusSchema, req.body);
  const data = await updateRoomStatus(hotelId, id, body, req.user);
  return res.json({ data });
}

export async function deleteHandler(req, res) {
  const { hotelId, id } = parseOrThrow(roomIdParamSchema, req.params);
  await deleteRoom(hotelId, id, req.user);
  return res.status(204).send();
}
