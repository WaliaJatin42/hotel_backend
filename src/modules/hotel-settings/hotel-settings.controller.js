import { parseOrThrow } from '../../common/validation.js';
import {
  hotelIdParamSchema,
  hotelSettingsSchema,
} from './hotel-settings.schema.js';
import {
  getHotelSettings,
  replaceHotelSettings,
} from './hotel-settings.service.js';

export async function getHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const data = await getHotelSettings(hotelId);
  return res.json({ data });
}

export async function replaceHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const settings = parseOrThrow(hotelSettingsSchema, req.body);
  const data = await replaceHotelSettings(hotelId, settings, req.user);
  return res.json({ data });
}
