import { z } from 'zod';
import { isValidDate } from '../../common/validation.js';

const dateSchema = z.string().trim().refine(isValidDate, 'Date must be valid YYYY-MM-DD');

export const hotelIdParamSchema = z.strictObject({ hotelId: z.uuid() });
export const idParamSchema = z.strictObject({ hotelId: z.uuid(), id: z.uuid() });

export const createGroupBookingSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(150),
    organization: z.string().trim().max(150).nullable().optional(),
    contact_name: z.string().trim().max(150).nullable().optional(),
    contact_email: z.string().trim().toLowerCase().pipe(z.email()).nullable().optional(),
    contact_phone: z.string().trim().max(40).nullable().optional(),
    arrival_date: dateSchema,
    departure_date: dateSchema,
    cutoff_date: dateSchema,
    status: z.enum(['tentative', 'definite']).default('tentative'),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .refine((d) => d.departure_date > d.arrival_date, {
    message: 'departure_date must be after arrival_date',
  });

export const updateGroupBookingSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(150).optional(),
    organization: z.string().trim().max(150).nullable().optional(),
    contact_name: z.string().trim().max(150).nullable().optional(),
    contact_email: z.string().trim().toLowerCase().pipe(z.email()).nullable().optional(),
    contact_phone: z.string().trim().max(40).nullable().optional(),
    arrival_date: dateSchema.optional(),
    departure_date: dateSchema.optional(),
    cutoff_date: dateSchema.optional(),
    status: z.enum(['tentative', 'definite', 'cancelled']).optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: 'At least one field must be provided' });

export const replaceBlocksSchema = z.strictObject({
  blocks: z.array(
    z.strictObject({
      room_type_id: z.uuid(),
      stay_date: dateSchema,
      rooms_blocked: z.number().int().min(0).max(1000),
    })
  ),
});
