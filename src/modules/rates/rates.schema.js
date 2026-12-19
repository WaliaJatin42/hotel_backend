import { z } from 'zod';
import { isValidDate } from '../../common/validation.js';
import { diffDays } from '../../common/dates.js';

const dateSchema = z.string().trim().refine(isValidDate, 'Date must be valid YYYY-MM-DD');

export const hotelIdParamSchema = z.strictObject({ hotelId: z.uuid() });
export const seasonIdParamSchema = z.strictObject({ hotelId: z.uuid(), id: z.uuid() });

export const createSeasonSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(120),
    start_date: dateSchema,
    end_date: dateSchema,
    priority: z.number().int().min(-1000).max(1000).default(0),
    days_of_week: z.array(z.number().int().min(1).max(7)).min(1).default([1, 2, 3, 4, 5, 6, 7]),
  })
  .refine((d) => d.end_date >= d.start_date, {
    message: 'end_date must be on or after start_date',
  });

export const replaceSeasonRatesSchema = z.strictObject({
  rates: z.array(
    z.strictObject({
      rate_plan_id: z.uuid(),
      room_type_id: z.uuid(),
      base_rate: z.number().min(0),
      extra_adult_rate: z.number().min(0).default(0),
      extra_child_rate: z.number().min(0).default(0),
    })
  ),
});

export const generateDailyRatesSchema = z
  .strictObject({
    from: dateSchema,
    to: dateSchema,
    ratePlanIds: z.array(z.uuid()).optional(),
    roomTypeIds: z.array(z.uuid()).optional(),
  })
  .refine((d) => d.to >= d.from, { message: 'to must be on or after from' })
  .refine((d) => diffDays(d.from, d.to) <= 366, { message: 'Date range cannot exceed 366 days' });

export const listDailyRatesQuerySchema = z
  .strictObject({
    from: dateSchema,
    to: dateSchema,
    ratePlanId: z.uuid().optional(),
    roomTypeId: z.uuid().optional(),
  })
  .refine((d) => d.to >= d.from, { message: 'to must be on or after from' })
  .refine((d) => diffDays(d.from, d.to) <= 366, { message: 'Date range cannot exceed 366 days' });

export const bulkUpdateDailyRatesSchema = z
  .strictObject({
    from: dateSchema,
    to: dateSchema,
    rate_plan_id: z.uuid(),
    roomTypeIds: z.array(z.uuid()).min(1),
    base_rate: z.number().min(0).optional(),
    extra_adult_rate: z.number().min(0).optional(),
    extra_child_rate: z.number().min(0).optional(),
    is_override: z.boolean().optional(),
    stop_sell: z.boolean().optional(),
    closed_to_arrival: z.boolean().optional(),
    closed_to_departure: z.boolean().optional(),
    min_los: z.number().int().min(1).max(365).nullable().optional(),
    max_los: z.number().int().min(1).max(365).nullable().optional(),
  })
  .refine((d) => d.to >= d.from, { message: 'to must be on or after from' })
  .refine((d) => diffDays(d.from, d.to) <= 366, { message: 'Date range cannot exceed 366 days' })
  .refine(
    (d) =>
      d.base_rate !== undefined ||
      d.extra_adult_rate !== undefined ||
      d.extra_child_rate !== undefined ||
      d.stop_sell !== undefined ||
      d.closed_to_arrival !== undefined ||
      d.closed_to_departure !== undefined ||
      d.min_los !== undefined ||
      d.max_los !== undefined,
    { message: 'At least one rate or restriction field must be provided' }
  );
