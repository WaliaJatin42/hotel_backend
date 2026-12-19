import { z } from 'zod';
import { isValidDate } from '../../common/validation.js';
import { diffDays } from '../../common/dates.js';

const dateSchema = z.string().trim().refine(isValidDate, 'Date must be valid YYYY-MM-DD');

export const hotelIdParamSchema = z.strictObject({ hotelId: z.uuid() });

export const quoteSchema = z
  .strictObject({
    room_type_id: z.uuid(),
    rate_plan_id: z.uuid(),
    check_in: dateSchema,
    check_out: dateSchema,
    adults: z.number().int().min(1).max(20),
    children: z.number().int().min(0).max(20).default(0),
    rooms: z.number().int().min(1).max(50).default(1),
    promo_code: z.string().trim().min(1).max(40).nullable().optional(),
    package_ids: z.array(z.uuid()).default([]),
  })
  .refine((d) => d.check_out > d.check_in, {
    message: 'check_out must be after check_in',
  })
  .refine((d) => diffDays(d.check_in, d.check_out) <= 365, {
    message: 'Stay cannot exceed 365 nights',
  });

export const availabilityQuerySchema = z
  .strictObject({
    check_in: dateSchema,
    check_out: dateSchema,
    adults: z.coerce.number().int().min(1).max(20).default(2),
    children: z.coerce.number().int().min(0).max(20).default(0),
    rooms: z.coerce.number().int().min(1).max(50).default(1),
    rate_plan_id: z.uuid().optional(),
  })
  .refine((d) => d.check_out > d.check_in, {
    message: 'check_out must be after check_in',
  })
  .refine((d) => diffDays(d.check_in, d.check_out) <= 365, {
    message: 'Stay cannot exceed 365 nights',
  });
