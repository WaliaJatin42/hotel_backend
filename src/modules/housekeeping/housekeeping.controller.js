import { parseOrThrow } from '../../common/validation.js';
import {
  assignTasksSchema,
  boardQuerySchema,
  createLinenItemSchema,
  createLinenMovementSchema,
  createLostFoundSchema,
  createRoomBlockSchema,
  createTaskSchema,
  finishTaskSchema,
  hotelIdParamSchema,
  idParamSchema,
  inspectTaskSchema,
  listTasksQuerySchema,
  minibarChargeSchema,
  roomIdParamSchema,
  updateLinenItemSchema,
  updateLostFoundSchema,
  updateRoomHkStateSchema,
  updateTaskSchema,
} from './housekeeping.schema.js';
import {
  assignTasks,
  createLinenItem,
  createLostFound,
  createRoomBlock,
  createTask,
  finishTask,
  getHousekeepingBoard,
  getLinenStock,
  getMyTasks,
  inspectTask,
  listLinenItems,
  listLostFound,
  listRoomBlocks,
  listTasks,
  postMinibarCharge,
  recordLinenMovement,
  releaseRoomBlock,
  startTask,
  updateLinenItem,
  updateLostFound,
  updateRoomHkState,
  updateTask,
} from './housekeeping.service.js';

export async function boardHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const { date } = parseOrThrow(boardQuerySchema, req.query);
  return res.json(await getHousekeepingBoard(hotelId, date));
}

export async function listTasksHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const filters = parseOrThrow(listTasksQuerySchema, req.query);
  return res.json({ data: await listTasks(hotelId, filters) });
}

export async function createTaskHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createTaskSchema, req.body);
  return res.status(201).json({ data: await createTask(hotelId, body, req.user) });
}

export async function updateTaskHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(updateTaskSchema, req.body);
  return res.json({ data: await updateTask(hotelId, id, body, req.user) });
}

export async function assignTasksHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(assignTasksSchema, req.body);
  return res.json({ data: await assignTasks(hotelId, body, req.user) });
}

export async function myTasksHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  return res.json({ data: await getMyTasks(hotelId, req.user.id) });
}

export async function startTaskHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  return res.json({ data: await startTask(hotelId, id, req.user) });
}

export async function finishTaskHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(finishTaskSchema, req.body ?? {});
  return res.json({ data: await finishTask(hotelId, id, body, req.user) });
}

export async function inspectTaskHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(inspectTaskSchema, req.body);
  return res.json({ data: await inspectTask(hotelId, id, body, req.user) });
}

export async function updateRoomHkStateHandler(req, res) {
  const { hotelId, roomId } = parseOrThrow(roomIdParamSchema, req.params);
  const body = parseOrThrow(updateRoomHkStateSchema, req.body);
  return res.json({ data: await updateRoomHkState(hotelId, roomId, body, req.user) });
}

export async function listRoomBlocksHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  return res.json({ data: await listRoomBlocks(hotelId) });
}

export async function createRoomBlockHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createRoomBlockSchema, req.body);
  return res.status(201).json({ data: await createRoomBlock(hotelId, body, req.user) });
}

export async function releaseRoomBlockHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  return res.json({ data: await releaseRoomBlock(hotelId, id, req.user) });
}

export async function listLinenItemsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  return res.json({ data: await listLinenItems(hotelId) });
}

export async function createLinenItemHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createLinenItemSchema, req.body);
  return res.status(201).json({ data: await createLinenItem(hotelId, body, req.user) });
}

export async function updateLinenItemHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(updateLinenItemSchema, req.body);
  return res.json({ data: await updateLinenItem(hotelId, id, body, req.user) });
}

export async function linenStockHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  return res.json({ data: await getLinenStock(hotelId) });
}

export async function createLinenMovementHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createLinenMovementSchema, req.body);
  return res.status(201).json({ data: await recordLinenMovement(hotelId, body, req.user) });
}

export async function listLostFoundHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  return res.json({ data: await listLostFound(hotelId) });
}

export async function createLostFoundHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createLostFoundSchema, req.body);
  return res.status(201).json({ data: await createLostFound(hotelId, body, req.user) });
}

export async function updateLostFoundHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(updateLostFoundSchema, req.body);
  return res.json({ data: await updateLostFound(hotelId, id, body, req.user) });
}

export async function minibarHandler(req, res) {
  const { hotelId, roomId } = parseOrThrow(roomIdParamSchema, req.params);
  const { items } = parseOrThrow(minibarChargeSchema, req.body);
  return res.status(201).json({ data: await postMinibarCharge(hotelId, roomId, items, req.user) });
}
