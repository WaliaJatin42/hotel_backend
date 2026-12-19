import { parseOrThrow } from '../../common/validation.js';
import {
  historyQuerySchema,
  hotelIdParamSchema,
  hotelKeyParamSchema,
  putFeatureFlagSchema,
  putNumberingSchema,
  putSettingSchema,
} from './settings.schema.js';
import * as svc from './settings.service.js';

export async function getRegistryHandler(_req, res) { res.json({ data: svc.getRegistry() }); }
export async function getGroupSettingsHandler(_req, res) { res.json({ data: await svc.getAllSettings(null) }); }
export async function putGroupSettingHandler(req, res) {
  const body = parseOrThrow(putSettingSchema, req.body);
  res.json({ data: await svc.setSetting('group', null, body, req.user) });
}
export async function getHotelConfigHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  res.json({ data: await svc.getAllSettings(hotelId) });
}
export async function putHotelConfigHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(putSettingSchema, req.body);
  res.json({ data: await svc.setSetting('hotel', hotelId, body, req.user) });
}
export async function revertHotelConfigHandler(req, res) {
  const { hotelId, key } = parseOrThrow(hotelKeyParamSchema, req.params);
  await svc.revertHotelSetting(hotelId, key, req.user);
  res.status(204).send();
}
export async function getHistoryHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const q = parseOrThrow(historyQuerySchema, req.query);
  res.json({ data: await svc.listSettingHistory(hotelId, q) });
}
export async function listNumberingHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  res.json({ data: await svc.listNumberingFormats(hotelId) });
}
export async function putNumberingHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(putNumberingSchema, req.body);
  res.json({ data: await svc.upsertNumberingFormat(hotelId, body, req.user) });
}
export async function listFeatureFlagsHandler(_req, res) {
  res.json({ data: await svc.listFeatureFlags() });
}
export async function putFeatureFlagHandler(req, res) {
  const body = parseOrThrow(putFeatureFlagSchema, req.body);
  const scopeType = body.hotel_id ? 'hotel' : 'group';
  res.json({ data: await svc.setSetting(scopeType, body.hotel_id ?? null, { key: body.key, value: body.enabled, reason: body.reason }, req.user) });
}
