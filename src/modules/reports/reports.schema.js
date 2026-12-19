import { z } from 'zod';
import { isValidCurrencyCode, isValidDate } from '../../common/validation.js';

const uuid = z.string().uuid();
const dateStr = z.string().refine(isValidDate, { message: 'Invalid date (YYYY-MM-DD)' });
const currencyCode = z.string().trim().length(3).transform((s) => s.toUpperCase()).refine(isValidCurrencyCode, {
  message: 'Invalid ISO 4217 currency code',
});

export const idParamSchema = z.strictObject({ id: uuid });
export const hotelIdParamSchema = z.strictObject({ hotelId: uuid });
export const hotelReportParamSchema = z.strictObject({
  hotelId: uuid,
  key: z.string().trim().min(1).max(80),
});
export const reportKeyParamSchema = z.strictObject({
  key: z.string().trim().min(1).max(80),
});

export const dateRangeParamsSchema = z.strictObject({
  from: dateStr,
  to: dateStr,
  currency: currencyCode.optional(),
}).refine((v) => v.to >= v.from, { message: 'to must be >= from' });

export const groupRunSchema = z.strictObject({
  from: dateStr,
  to: dateStr,
  currency: currencyCode,
  rate_date: dateStr.optional(),
}).refine((v) => v.to >= v.from, { message: 'to must be >= from' });

export const dashboardQuerySchema = z.strictObject({
  date: dateStr.optional(),
});

export const rebuildStatsSchema = z.strictObject({
  from: dateStr,
  to: dateStr,
}).refine((v) => v.to >= v.from, { message: 'to must be >= from' });

export const listExchangeRatesQuerySchema = z.strictObject({
  from: dateStr.optional(),
  to: dateStr.optional(),
  currency: currencyCode.optional(),
});

export const upsertExchangeRateSchema = z.strictObject({
  rate_date: dateStr,
  from_currency: currencyCode,
  to_currency: currencyCode,
  rate: z.number().positive().max(1000000),
  source: z.string().trim().max(80).nullable().optional(),
});

export const createSavedReportSchema = z.strictObject({
  report_key: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(150),
  params: z.record(z.string(), z.unknown()).default({}),
  schedule_cron: z.string().trim().max(80).nullable().optional(),
  timezone: z.string().trim().max(80).nullable().optional(),
  format: z.enum(['csv', 'xlsx', 'pdf']).default('csv'),
  recipients: z.array(z.string().trim().email()).max(50).default([]),
  is_active: z.boolean().default(true),
});

export const updateSavedReportSchema = createSavedReportSchema.partial().refine(
  (v) => Object.keys(v).length > 0,
  { message: 'At least one field must be provided' }
);
