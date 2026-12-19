import { parseOrThrow } from '../../common/validation.js';
import {
  availableRoomsQuerySchema,
  checkInSchema,
  checkOutSchema,
  createHandoverSchema,
  createRequestSchema,
  dateQuerySchema,
  extendStaySchema,
  hotelIdParamSchema,
  idParamSchema,
  issueKeySchema,
  listRequestsQuerySchema,
  moveRoomSchema,
  revokeKeySchema,
  shortenStaySchema,
  updateRequestSchema,
  walkInSchema,
} from './front-desk.schema.js';
import {
  acknowledgeHandoverNote,
  checkIn,
  checkOut,
  createGuestRequest,
  createHandoverNote,
  deleteGuestRequest,
  extendStay,
  getArrivals,
  getAvailableRoomsForCheckIn,
  getDepartures,
  getInHouse,
  getRoomRack,
  getStayById,
  issueStayKeys,
  listGuestRequests,
  listHandoverNotes,
  listStayKeys,
  moveRoom,
  revokeKeyCard,
  shortenStay,
  updateGuestRequest,
  walkIn,
} from './front-desk.service.js';

export async function arrivalsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const { date } = parseOrThrow(dateQuerySchema, req.query);
  return res.json(await getArrivals(hotelId, date));
}

export async function departuresHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const { date } = parseOrThrow(dateQuerySchema, req.query);
  return res.json(await getDepartures(hotelId, date));
}

export async function inHouseHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  return res.json({ data: await getInHouse(hotelId) });
}

export async function roomRackHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  return res.json(await getRoomRack(hotelId));
}

export async function availableRoomsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const { reservationRoomId, includeUpgrades } = parseOrThrow(availableRoomsQuerySchema, req.query);
  return res.json({
    data: await getAvailableRoomsForCheckIn(hotelId, reservationRoomId, includeUpgrades === 'true'),
  });
}

export async function checkInHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(checkInSchema, req.body);
  const result = await checkIn(hotelId, body, req.user);
  return res.status(result.idempotent ? 200 : 201).json({
    data: result.stay,
    keys: result.keys,
    warnings: result.warnings,
    alert_notes: result.alertNotes,
    idempotent: result.idempotent,
  });
}

export async function walkInHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(walkInSchema, req.body);
  const result = await walkIn(hotelId, body, req.user);
  if (result.checkInFailed) {
    return res.status(409).json({
      error: result.checkInError,
      reservation: result.reservation,
    });
  }
  return res.status(201).json({ data: result });
}

export async function getStayHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  return res.json({ data: await getStayById(hotelId, id) });
}

export async function checkOutHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(checkOutSchema, req.body ?? {});
  return res.json({ data: await checkOut(hotelId, id, body, req.user) });
}

export async function moveRoomHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(moveRoomSchema, req.body);
  return res.json({ data: await moveRoom(hotelId, id, body, req.user) });
}

export async function extendStayHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(extendStaySchema, req.body);
  return res.json({ data: await extendStay(hotelId, id, body, req.user) });
}

export async function shortenStayHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(shortenStaySchema, req.body);
  return res.json({ data: await shortenStay(hotelId, id, body, req.user) });
}

export async function listKeysHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  return res.json({ data: await listStayKeys(hotelId, id) });
}

export async function issueKeysHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(issueKeySchema, req.body);
  return res.status(201).json({ data: await issueStayKeys(hotelId, id, body, req.user) });
}

export async function revokeKeyHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  const { status } = parseOrThrow(revokeKeySchema, req.body ?? {});
  return res.json({ data: await revokeKeyCard(hotelId, id, status, req.user) });
}

export async function listRequestsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const filters = parseOrThrow(listRequestsQuerySchema, req.query);
  return res.json({ data: await listGuestRequests(hotelId, filters) });
}

export async function createRequestHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createRequestSchema, req.body);
  return res.status(201).json({ data: await createGuestRequest(hotelId, body, req.user) });
}

export async function updateRequestHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(updateRequestSchema, req.body);
  return res.json({ data: await updateGuestRequest(hotelId, id, body, req.user) });
}

export async function deleteRequestHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  await deleteGuestRequest(hotelId, id, req.user);
  return res.status(204).send();
}

export async function listHandoverHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  return res.json({ data: await listHandoverNotes(hotelId) });
}

export async function createHandoverHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createHandoverSchema, req.body);
  return res.status(201).json({ data: await createHandoverNote(hotelId, body, req.user) });
}

export async function ackHandoverHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  return res.json({ data: await acknowledgeHandoverNote(hotelId, id, req.user) });
}
