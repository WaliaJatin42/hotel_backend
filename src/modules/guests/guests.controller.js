import { parseOrThrow } from '../../common/validation.js';
import { getRequestHotelId } from '../../common/permissions.js';
import {
  createDocumentSchema,
  createGuestSchema,
  createNoteSchema,
  deleteGuestQuerySchema,
  docParamSchema,
  idParamSchema,
  mergeGuestsSchema,
  putConsentsSchema,
  searchGuestsQuerySchema,
  updateGuestSchema,
} from './guests.schema.js';
import {
  addGuestNote,
  createGuest,
  createGuestDocument,
  deleteGuestDocument,
  deleteOrAnonymizeGuest,
  getGuestById,
  getGuestStays,
  listGuestDocuments,
  listGuestNotes,
  mergeGuests,
  putGuestConsents,
  revealGuestDocument,
  searchGuests,
  updateGuest,
} from './guests.service.js';

export async function listHandler(req, res) {
  const filters = parseOrThrow(searchGuestsQuerySchema, req.query);
  return res.json(await searchGuests(req.user, filters));
}

export async function createHandler(req, res) {
  const body = parseOrThrow(createGuestSchema, req.body);
  const result = await createGuest(body, req.user, getRequestHotelId(req));
  return res.status(201).json({ data: result.guest, duplicate_candidates: result.duplicate_candidates });
}

export async function getHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  return res.json({ data: await getGuestById(id, req.user) });
}

export async function updateHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(updateGuestSchema, req.body);
  return res.json({ data: await updateGuest(id, body, req.user) });
}

export async function deleteHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  const { anonymize, confirm } = parseOrThrow(deleteGuestQuerySchema, req.query);
  const result = await deleteOrAnonymizeGuest(id, req.user, {
    anonymize: anonymize === 'true',
    confirm: confirm === 'true',
  });
  return res.json({ data: result });
}

export async function mergeHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  const { duplicate_ids } = parseOrThrow(mergeGuestsSchema, req.body);
  return res.json({ data: await mergeGuests(id, duplicate_ids, req.user) });
}

export async function staysHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  return res.json({ data: await getGuestStays(id, req.user) });
}

export async function listNotesHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  return res.json({ data: await listGuestNotes(id, req.user) });
}

export async function addNoteHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(createNoteSchema, req.body);
  return res.status(201).json({ data: await addGuestNote(id, body, req.user) });
}

export async function putConsentsHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  const { consents } = parseOrThrow(putConsentsSchema, req.body);
  return res.json({ data: await putGuestConsents(id, consents, req.user) });
}

export async function listDocsHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  return res.json({ data: await listGuestDocuments(id, req.user) });
}

export async function createDocHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(createDocumentSchema, req.body);
  return res.status(201).json({ data: await createGuestDocument(id, body, req.user) });
}

export async function revealDocHandler(req, res) {
  const { id, docId } = parseOrThrow(docParamSchema, req.params);
  return res.json({ data: await revealGuestDocument(id, docId, req.user) });
}

export async function deleteDocHandler(req, res) {
  const { id, docId } = parseOrThrow(docParamSchema, req.params);
  await deleteGuestDocument(id, docId, req.user);
  return res.status(204).send();
}
