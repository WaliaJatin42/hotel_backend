import { z } from 'zod';
import { isValidDate } from '../../common/validation.js';

const dateSchema = z.string().trim().refine(isValidDate, 'Date must be valid YYYY-MM-DD');

export const hotelIdParamSchema = z.strictObject({ hotelId: z.uuid() });
export const idParamSchema = z.strictObject({ hotelId: z.uuid(), id: z.uuid() });

export const listWaitlistQuerySchema = z.strictObject({
  status: z.enum(['waiting', 'notified', 'converted', 'expired', 'cancelled']).optional(),
  room_type_id: z.uuid().optional(),
});

export const createWaitlistSchema = z
  .strictObject({
    room_type_id: z.uuid(),
    check_in: dateSchema,
    check_out: dateSchema,
    rooms: z.number().int().min(1).max(20).default(1),
    adults: z.number().int().min(1).max(20).default(1),
    children: z.number().int().min(0).max(20).default(0),
    contact_name: z.string().trim().min(1).max(150),
    contact_email: z.string().trim().toLowerCase().pipe(z.email()).nullable().optional(),
    contact_phone: z.string().trim().max(40).nullable().optional(),
  })
  .refine((d) => d.check_out > d.check_in, {
    message: 'check_out must be after check_in',
  });

export const updateWaitlistSchema = z
  .strictObject({
    status: z.enum(['waiting', 'notified', 'converted', 'expired', 'cancelled']).optional(),
    rooms: z.number().int().min(1).max(20).optional(),
    adults: z.number().int().min(1).max(20).optional(),
    children: z.number().int().min(0).max(20).optional(),
    contact_name: z.string().trim().min(1).max(150).optional(),
    contact_email: z.string().trim().toLowerCase().pipe(z.email()).nullable().optional(),
    contact_phone: z.string().trim().max(40).nullable().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: 'At least one field must be provided' });
