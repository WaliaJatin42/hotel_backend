import { parseOrThrow } from '../../common/validation.js';
import {
  availabilityQuerySchema,
  hotelIdParamSchema,
  quoteSchema,
} from './pricing.schema.js';
import { calculateQuote, searchAvailability } from './pricing.service.js';

export async function quoteHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(quoteSchema, req.body);
  const data = await calculateQuote(hotelId, body);
  return res.json({ data });
}

export async function availabilityHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const filters = parseOrThrow(availabilityQuerySchema, req.query);
  const result = await searchAvailability(hotelId, filters);
  return res.json(result);
}
