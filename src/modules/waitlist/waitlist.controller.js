import { parseOrThrow } from '../../common/validation.js';
import {
  createWaitlistSchema,
  hotelIdParamSchema,
  idParamSchema,
  listWaitlistQuerySchema,
  updateWaitlistSchema,
} from './waitlist.schema.js';
import {
  createWaitlistEntry,
  deleteWaitlistEntry,
  listWaitlist,
  updateWaitlistEntry,
} from './waitlist.service.js';

export async function listHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const filters = parseOrThrow(listWaitlistQuerySchema, req.query);
  return res.json({ data: await listWaitlist(hotelId, filters) });
}

export async function createHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createWaitlistSchema, req.body);
  return res.status(201).json({ data: await createWaitlistEntry(hotelId, body, req.user) });
}

export async function updateHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(updateWaitlistSchema, req.body);
  return res.json({ data: await updateWaitlistEntry(hotelId, id, body, req.user) });
}

export async function deleteHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  await deleteWaitlistEntry(hotelId, id, req.user);
  return res.status(204).send();
}
