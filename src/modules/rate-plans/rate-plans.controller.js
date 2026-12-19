import { parseOrThrow } from '../../common/validation.js';
import {
  createRatePlanSchema,
  hotelIdParamSchema,
  ratePlanIdParamSchema,
  replaceRatePlanRoomTypesSchema,
  updateRatePlanSchema,
} from './rate-plans.schema.js';
import {
  createRatePlan,
  deleteRatePlan,
  getRatePlanById,
  listRatePlans,
  replaceRatePlanRoomTypes,
  updateRatePlan,
} from './rate-plans.service.js';

export async function listHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const data = await listRatePlans(hotelId);
  return res.json({ data });
}

export async function getHandler(req, res) {
  const { hotelId, id } = parseOrThrow(ratePlanIdParamSchema, req.params);
  const data = await getRatePlanById(hotelId, id);
  return res.json({ data });
}

export async function createHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createRatePlanSchema, req.body);
  const data = await createRatePlan(hotelId, body, req.user);
  return res.status(201).json({ data });
}

export async function updateHandler(req, res) {
  const { hotelId, id } = parseOrThrow(ratePlanIdParamSchema, req.params);
  const body = parseOrThrow(updateRatePlanSchema, req.body);
  const data = await updateRatePlan(hotelId, id, body, req.user);
  return res.json({ data });
}

export async function replaceRoomTypesHandler(req, res) {
  const { hotelId, id } = parseOrThrow(ratePlanIdParamSchema, req.params);
  const { roomTypeIds } = parseOrThrow(replaceRatePlanRoomTypesSchema, req.body);
  const data = await replaceRatePlanRoomTypes(hotelId, id, roomTypeIds, req.user);
  return res.json({ data: { room_type_ids: data } });
}

export async function deleteHandler(req, res) {
  const { hotelId, id } = parseOrThrow(ratePlanIdParamSchema, req.params);
  await deleteRatePlan(hotelId, id, req.user);
  return res.status(204).send();
}
