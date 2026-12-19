import { parseOrThrow } from '../../common/validation.js';
import {
  createGroupBookingSchema,
  hotelIdParamSchema,
  idParamSchema,
  replaceBlocksSchema,
  updateGroupBookingSchema,
} from './group-bookings.schema.js';
import {
  createGroupBooking,
  deleteGroupBooking,
  getGroupBookingById,
  listGroupBookings,
  releaseGroupBooking,
  replaceGroupBlocks,
  updateGroupBooking,
} from './group-bookings.service.js';

export async function listHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  return res.json({ data: await listGroupBookings(hotelId) });
}

export async function getHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  return res.json({ data: await getGroupBookingById(hotelId, id) });
}

export async function createHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createGroupBookingSchema, req.body);
  return res.status(201).json({ data: await createGroupBooking(hotelId, body, req.user) });
}

export async function updateHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(updateGroupBookingSchema, req.body);
  return res.json({ data: await updateGroupBooking(hotelId, id, body, req.user) });
}

export async function replaceBlocksHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  const { blocks } = parseOrThrow(replaceBlocksSchema, req.body);
  return res.json({ data: await replaceGroupBlocks(hotelId, id, blocks, req.user) });
}

export async function releaseHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  const result = await releaseGroupBooking(hotelId, id, req.user);
  return res.json({ data: result.group, releasedRooms: result.releasedRooms });
}

export async function deleteHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  await deleteGroupBooking(hotelId, id, req.user);
  return res.status(204).send();
}
