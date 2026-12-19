import { parseOrThrow } from '../../common/validation.js';
import {
  addReservationRoomSchema,
  assignRoomSchema,
  cancelReservationSchema,
  createHoldSchema,
  createReservationSchema,
  hotelIdParamSchema,
  listReservationsQuerySchema,
  modifyReservationRoomSchema,
  reservationIdParamSchema,
  reservationRoomParamSchema,
  updateReservationSchema,
} from './reservations.schema.js';
import {
  addReservationRoom,
  assignPhysicalRoom,
  cancelReservation,
  createHold,
  createReservation,
  getReservationById,
  listReservations,
  modifyReservationRoom,
  releaseHold,
  updateReservation,
} from './reservations.service.js';

export async function createHoldHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createHoldSchema, req.body);
  const data = await createHold(hotelId, body, req.user);
  return res.status(201).json({ data });
}

export async function releaseHoldHandler(req, res) {
  const { hotelId, id } = parseOrThrow(reservationIdParamSchema, req.params);
  await releaseHold(hotelId, id, req.user);
  return res.status(204).send();
}

export async function createHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createReservationSchema, req.body);
  const rawIdem = req.headers['idempotency-key'];
  const idempotencyKey = typeof rawIdem === 'string' && rawIdem.trim().length > 0 ? rawIdem.trim() : null;

  const { reservation, replayed, warnings } = await createReservation(hotelId, body, req.user, idempotencyKey);
  return res.status(replayed ? 200 : 201).json({
    data: reservation,
    replayed,
    ...(warnings ? { warnings } : {}),
  });
}

export async function listHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const filters = parseOrThrow(listReservationsQuerySchema, req.query);
  const result = await listReservations(hotelId, filters, req.user);
  return res.json(result);
}

export async function getHandler(req, res) {
  const { hotelId, id } = parseOrThrow(reservationIdParamSchema, req.params);
  const data = await getReservationById(hotelId, id);
  return res.json({ data });
}

export async function updateHandler(req, res) {
  const { hotelId, id } = parseOrThrow(reservationIdParamSchema, req.params);
  const body = parseOrThrow(updateReservationSchema, req.body);
  const data = await updateReservation(hotelId, id, body, req.user);
  return res.json({ data });
}

export async function addRoomHandler(req, res) {
  const { hotelId, id } = parseOrThrow(reservationIdParamSchema, req.params);
  const body = parseOrThrow(addReservationRoomSchema, req.body);
  const data = await addReservationRoom(hotelId, id, body, req.user);
  return res.status(201).json({ data });
}

export async function modifyRoomHandler(req, res) {
  const { hotelId, id, roomId } = parseOrThrow(reservationRoomParamSchema, req.params);
  const body = parseOrThrow(modifyReservationRoomSchema, req.body);
  const data = await modifyReservationRoom(hotelId, id, roomId, body, req.user);
  return res.json({ data });
}

export async function cancelHandler(req, res) {
  const { hotelId, id } = parseOrThrow(reservationIdParamSchema, req.params);
  const body = parseOrThrow(cancelReservationSchema, req.body ?? {});
  const data = await cancelReservation(hotelId, id, body, req.user);
  return res.json({ data });
}

export async function assignRoomHandler(req, res) {
  const { hotelId, id } = parseOrThrow(reservationIdParamSchema, req.params);
  const body = parseOrThrow(assignRoomSchema, req.body);
  const data = await assignPhysicalRoom(hotelId, id, body, req.user);
  return res.json({ data });
}

export async function listEventsHandler(req, res) {
  const { hotelId, id } = parseOrThrow(reservationIdParamSchema, req.params);
  const reservation = await getReservationById(hotelId, id);
  return res.json({ data: reservation.events });
}
