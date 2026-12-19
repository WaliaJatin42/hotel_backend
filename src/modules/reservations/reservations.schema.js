import { z } from 'zod';
import { isValidDate } from '../../common/validation.js';

const dateSchema = z.string().trim().refine(isValidDate, 'Date must be valid YYYY-MM-DD');

export const hotelIdParamSchema = z.strictObject({ hotelId: z.uuid() });
export const reservationIdParamSchema = z.strictObject({ hotelId: z.uuid(), id: z.uuid() });
export const reservationRoomParamSchema = z.strictObject({
  hotelId: z.uuid(),
  id: z.uuid(),
  roomId: z.uuid(),
});

export const createHoldSchema = z
  .strictObject({
    room_type_id: z.uuid(),
    check_in: dateSchema,
    check_out: dateSchema,
    rooms: z.number().int().min(1).max(50).default(1),
    session_key: z.string().trim().min(1).max(120).optional(),
  })
  .refine((d) => d.check_out > d.check_in, {
    message: 'check_out must be after check_in',
  });

const roomInputSchema = z
  .strictObject({
    room_type_id: z.uuid(),
    rate_plan_id: z.uuid(),
    check_in: dateSchema,
    check_out: dateSchema,
    adults: z.number().int().min(1).max(20).default(1),
    children: z.number().int().min(0).max(20).default(0),
    promo_code: z.string().trim().min(1).max(40).nullable().optional(),
    package_ids: z.array(z.uuid()).default([]),
    override_total: z.number().min(0).optional(),
    override_reason: z.string().trim().min(1).max(300).optional(),
  })
  .refine((d) => d.check_out > d.check_in, {
    message: 'check_out must be after check_in',
  })
  .refine(
    (d) => d.override_total === undefined || Boolean(d.override_reason),
    { message: 'override_reason is required when override_total is provided' }
  );

export const createReservationSchema = z.strictObject({
  source: z.enum(['direct', 'phone', 'walk_in', 'website', 'corporate', 'ota']).default('direct'),
  channel_ref: z.string().trim().max(100).nullable().optional(),
  group_id: z.uuid().nullable().optional(),
  guest_id: z.uuid().nullable().optional(),
  hold_id: z.uuid().nullable().optional(),
  contact_name: z.string().trim().min(1).max(150),
  contact_email: z.string().trim().toLowerCase().pipe(z.email()).nullable().optional(),
  contact_phone: z.string().trim().max(40).nullable().optional(),
  promo_code: z.string().trim().min(1).max(40).nullable().optional(),
  special_requests: z.string().trim().max(1000).nullable().optional(),
  status: z.enum(['pending', 'confirmed']).default('confirmed'),
  rooms: z.array(roomInputSchema).min(1).max(20),
});

export const listReservationsQuerySchema = z.strictObject({
  cursor: z.string().trim().min(1).optional(),
  status: z.enum(['pending', 'confirmed', 'checked_in', 'checked_out', 'cancelled', 'no_show']).optional(),
  from: dateSchema.optional(),
  to: dateSchema.optional(),
  name: z.string().trim().max(150).optional(),
  email: z.string().trim().max(150).optional(),
  confirmation_no: z.string().trim().max(40).optional(),
});

export const updateReservationSchema = z.strictObject({
  version: z.number().int().min(1),
  status: z.enum(['pending', 'confirmed', 'checked_in', 'checked_out', 'no_show']).optional(),
  contact_name: z.string().trim().min(1).max(150).optional(),
  contact_email: z.string().trim().toLowerCase().pipe(z.email()).nullable().optional(),
  contact_phone: z.string().trim().max(40).nullable().optional(),
  special_requests: z.string().trim().max(1000).nullable().optional(),
});

export const addReservationRoomSchema = z.strictObject({
  version: z.number().int().min(1),
  room: roomInputSchema,
});

export const modifyReservationRoomSchema = z.strictObject({
  version: z.number().int().min(1),
  room_type_id: z.uuid().optional(),
  rate_plan_id: z.uuid().optional(),
  check_in: dateSchema.optional(),
  check_out: dateSchema.optional(),
  adults: z.number().int().min(1).max(20).optional(),
  children: z.number().int().min(0).max(20).optional(),
  promo_code: z.string().trim().min(1).max(40).nullable().optional(),
  package_ids: z.array(z.uuid()).optional(),
});

export const cancelReservationSchema = z.strictObject({
  reason: z.string().trim().max(500).optional(),
});

export const assignRoomSchema = z.strictObject({
  reservation_room_id: z.uuid(),
  room_id: z.uuid(),
  allow_upgrade: z.boolean().default(false),
});
