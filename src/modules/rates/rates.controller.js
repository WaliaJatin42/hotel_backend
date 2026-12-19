import { parseOrThrow } from '../../common/validation.js';
import {
  bulkUpdateDailyRatesSchema,
  createSeasonSchema,
  generateDailyRatesSchema,
  hotelIdParamSchema,
  listDailyRatesQuerySchema,
  replaceSeasonRatesSchema,
  seasonIdParamSchema,
} from './rates.schema.js';
import {
  bulkUpdateDailyRates,
  createSeason,
  generateDailyRates,
  listDailyRates,
  listSeasons,
  replaceSeasonRates,
} from './rates.service.js';

export async function listSeasonsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const data = await listSeasons(hotelId);
  return res.json({ data });
}

export async function createSeasonHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createSeasonSchema, req.body);
  const data = await createSeason(hotelId, body, req.user);
  return res.status(201).json({ data });
}

export async function replaceSeasonRatesHandler(req, res) {
  const { hotelId, id } = parseOrThrow(seasonIdParamSchema, req.params);
  const { rates } = parseOrThrow(replaceSeasonRatesSchema, req.body);
  const data = await replaceSeasonRates(hotelId, id, rates, req.user);
  return res.json({ data });
}

export async function generateDailyRatesHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(generateDailyRatesSchema, req.body);
  const data = await generateDailyRates(hotelId, body, req.user);
  return res.status(201).json({ data });
}

export async function listDailyRatesHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const filters = parseOrThrow(listDailyRatesQuerySchema, req.query);
  const data = await listDailyRates(hotelId, filters);
  return res.json({ data });
}

export async function bulkUpdateDailyRatesHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(bulkUpdateDailyRatesSchema, req.body);
  const data = await bulkUpdateDailyRates(hotelId, body, req.user);
  return res.json({ data, count: data.length });
}
