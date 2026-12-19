import { parseOrThrow } from '../../common/validation.js';
import {
  channelBookingWebhookSchema,
  channelCodeParamSchema,
  createApiKeySchema,
  createChannelSchema,
  createHotelChannelSchema,
  hotelIdParamSchema,
  hotelItemParamSchema,
  idParamSchema,
  listChannelResQuerySchema,
  publicAvailabilityQuerySchema,
  publicBookingSchema,
  publicHotelParamSchema,
  publicQuoteSchema,
  rateMappingsSchema,
  roomMappingsSchema,
  syncRequestSchema,
  updateChannelSchema,
  updateHotelChannelSchema,
} from './distribution.schema.js';
import * as svc from './distribution.service.js';

export async function listChannelsHandler(_req, res) {
  res.json({ data: await svc.listChannels() });
}
export async function createChannelHandler(req, res) {
  const body = parseOrThrow(createChannelSchema, req.body);
  res.status(201).json({ data: await svc.createChannel(body, req.user) });
}
export async function updateChannelHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(updateChannelSchema, req.body);
  res.json({ data: await svc.updateChannel(id, body, req.user) });
}

export async function listHotelChannelsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  res.json({ data: await svc.listHotelChannels(hotelId) });
}
export async function createHotelChannelHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createHotelChannelSchema, req.body);
  res.status(201).json({ data: await svc.createHotelChannel(hotelId, body, req.user) });
}
export async function updateHotelChannelHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(updateHotelChannelSchema, req.body);
  res.json({ data: await svc.updateHotelChannel(hotelId, id, body, req.user) });
}
export async function deleteHotelChannelHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  await svc.deleteHotelChannel(hotelId, id, req.user);
  res.status(204).send();
}
export async function testHotelChannelHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  res.json({ data: await svc.testHotelChannelConnection(hotelId, id) });
}
export async function setRoomMappingsHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const { mappings } = parseOrThrow(roomMappingsSchema, req.body);
  res.json({ data: await svc.setRoomMappings(hotelId, id, mappings, req.user) });
}
export async function setRateMappingsHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const { mappings } = parseOrThrow(rateMappingsSchema, req.body);
  res.json({ data: await svc.setRateMappings(hotelId, id, mappings, req.user) });
}
export async function syncChannelHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  const body = parseOrThrow(syncRequestSchema, req.body ?? {});
  res.json({ data: await svc.pushChannelAri(hotelId, id, body) });
}
export async function listChannelMessagesHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  res.json({ data: await svc.listChannelMessages(hotelId, id) });
}
export async function listChannelReservationsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const q = parseOrThrow(listChannelResQuerySchema, req.query);
  res.json({ data: await svc.listChannelReservations(hotelId, q) });
}
export async function channelHealthHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  res.json({ data: await svc.getChannelHealth(hotelId) });
}

export async function channelWebhookHandler(req, res) {
  const { channelCode } = parseOrThrow(channelCodeParamSchema, req.params);
  const body = parseOrThrow(channelBookingWebhookSchema, req.body);
  const sig = req.headers['x-webhook-signature'];
  const rawBody = req.rawBody ?? JSON.stringify(req.body);
  res.json({ data: await svc.ingestChannelBookingWebhook(channelCode, rawBody, sig, body) });
}

export async function listApiKeysHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  res.json({ data: await svc.listApiKeys(hotelId) });
}
export async function createApiKeyHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createApiKeySchema, req.body);
  res.status(201).json({ data: await svc.createApiKey(hotelId, body, req.user) });
}
export async function revokeApiKeyHandler(req, res) {
  const { hotelId, id } = parseOrThrow(hotelItemParamSchema, req.params);
  await svc.revokeApiKey(hotelId, id, req.user);
  res.status(204).send();
}

export async function publicAvailabilityHandler(req, res) {
  const { code } = parseOrThrow(publicHotelParamSchema, req.params);
  const q = parseOrThrow(publicAvailabilityQuerySchema, req.query);
  res.json({ data: await svc.publicSearchAvailability(code, q, req.apiKey) });
}
export async function publicQuoteHandler(req, res) {
  const { code } = parseOrThrow(publicHotelParamSchema, req.params);
  const body = parseOrThrow(publicQuoteSchema, req.body);
  res.json({ data: await svc.publicQuote(code, body, req.apiKey) });
}
export async function publicBookingHandler(req, res) {
  const { code } = parseOrThrow(publicHotelParamSchema, req.params);
  const body = parseOrThrow(publicBookingSchema, req.body);
  const idempotencyKey = req.headers['idempotency-key'];
  res.status(201).json({ data: await svc.publicCreateBooking(code, body, req.apiKey, idempotencyKey) });
}
