import { parseOrThrow } from '../../common/validation.js';
import {
  bulkUpdateInventorySchema,
  generateInventorySchema,
  hotelIdParamSchema,
  listInventoryQuerySchema,
} from './inventory.schema.js';
import {
  bulkUpdateInventory,
  generateInventory,
  listInventory,
} from './inventory.service.js';

export async function listHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const filters = parseOrThrow(listInventoryQuerySchema, req.query);
  const data = await listInventory(hotelId, filters);
  return res.json({ data });
}

export async function generateHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(generateInventorySchema, req.body);
  const data = await generateInventory(hotelId, body, req.user);
  return res.status(201).json({ data });
}

export async function bulkUpdateHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(bulkUpdateInventorySchema, req.body);
  const data = await bulkUpdateInventory(hotelId, body, req.user);
  return res.json({ data, count: data.length });
}
