import { z } from 'zod';
import { isValidDate } from '../../common/validation.js';
import { diffDays } from '../../common/dates.js';

const dateSchema = z.string().trim().refine(isValidDate, 'Date must be valid YYYY-MM-DD');

export const hotelIdParamSchema = z.strictObject({ hotelId: z.uuid() });

export const listInventoryQuerySchema = z
  .strictObject({
    from: dateSchema,
    to: dateSchema,
    roomTypeId: z.uuid().optional(),
  })
  .refine((d) => d.to >= d.from, { message: 'to must be on or after from' })
  .refine((d) => diffDays(d.from, d.to) <= 366, { message: 'Date range cannot exceed 366 days' });

export const generateInventorySchema = z
  .strictObject({
    from: dateSchema,
    to: dateSchema,
    roomTypeIds: z.array(z.uuid()).optional(),
  })
  .refine((d) => d.to >= d.from, { message: 'to must be on or after from' })
  .refine((d) => diffDays(d.from, d.to) <= 366, { message: 'Date range cannot exceed 366 days' });

export const bulkUpdateInventorySchema = z
  .strictObject({
    from: dateSchema,
    to: dateSchema,
    roomTypeIds: z.array(z.uuid()).min(1),
    total_rooms: z.number().int().min(0).max(5000).optional(),
    out_of_order: z.number().int().min(0).max(5000).optional(),
    overbooking_allowance: z.number().int().min(0).max(1000).optional(),
    stop_sell: z.boolean().optional(),
  })
  .refine((d) => d.to >= d.from, { message: 'to must be on or after from' })
  .refine((d) => diffDays(d.from, d.to) <= 366, { message: 'Date range cannot exceed 366 days' })
  .refine(
    (d) =>
      d.total_rooms !== undefined ||
      d.out_of_order !== undefined ||
      d.overbooking_allowance !== undefined ||
      d.stop_sell !== undefined,
    { message: 'At least one inventory field must be provided' }
  );
