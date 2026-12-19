import { parseOrThrow } from '../../common/validation.js';
import {
  createBuildingSchema,
  createFloorSchema,
  deleteFloorQuerySchema,
  entityIdParamSchema,
  hotelIdParamSchema,
  updateBuildingSchema,
  updateFloorSchema,
} from './structure.schema.js';
import {
  createBuilding,
  createFloor,
  deleteBuilding,
  deleteFloor,
  listBuildings,
  listFloors,
  updateBuilding,
  updateFloor,
} from './structure.service.js';

export async function listBuildingsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const data = await listBuildings(hotelId);
  return res.json({ data });
}

export async function createBuildingHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createBuildingSchema, req.body);
  const data = await createBuilding(hotelId, body, req.user);
  return res.status(201).json({ data });
}

export async function updateBuildingHandler(req, res) {
  const { hotelId, id } = parseOrThrow(entityIdParamSchema, req.params);
  const body = parseOrThrow(updateBuildingSchema, req.body);
  const data = await updateBuilding(hotelId, id, body, req.user);
  return res.json({ data });
}

export async function deleteBuildingHandler(req, res) {
  const { hotelId, id } = parseOrThrow(entityIdParamSchema, req.params);
  await deleteBuilding(hotelId, id, req.user);
  return res.status(204).send();
}

export async function listFloorsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const data = await listFloors(hotelId);
  return res.json({ data });
}

export async function createFloorHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createFloorSchema, req.body);
  const data = await createFloor(hotelId, body, req.user);
  return res.status(201).json({ data });
}

export async function updateFloorHandler(req, res) {
  const { hotelId, id } = parseOrThrow(entityIdParamSchema, req.params);
  const body = parseOrThrow(updateFloorSchema, req.body);
  const data = await updateFloor(hotelId, id, body, req.user);
  return res.json({ data });
}

export async function deleteFloorHandler(req, res) {
  const { hotelId, id } = parseOrThrow(entityIdParamSchema, req.params);
  const { confirm } = parseOrThrow(deleteFloorQuerySchema, req.query);
  await deleteFloor(hotelId, id, req.user, { confirm: confirm === 'true' });
  return res.status(204).send();
}
