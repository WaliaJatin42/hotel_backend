import { parseOrThrow } from '../../common/validation.js';
import {
  createFeedbackSchema,
  hotelIdParamSchema,
  idParamSchema,
  listFeedbackQuerySchema,
  updateFeedbackSchema,
} from './feedback.schema.js';
import {
  createFeedback,
  listFeedback,
  updateFeedback,
} from './feedback.service.js';

export async function listHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const filters = parseOrThrow(listFeedbackQuerySchema, req.query);
  return res.json({ data: await listFeedback(hotelId, filters) });
}

export async function createHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createFeedbackSchema, req.body);
  return res.status(201).json({ data: await createFeedback(hotelId, body, req.user) });
}

export async function updateHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(updateFeedbackSchema, req.body);
  return res.json({ data: await updateFeedback(hotelId, id, body, req.user) });
}
