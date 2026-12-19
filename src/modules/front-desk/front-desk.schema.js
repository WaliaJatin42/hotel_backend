import { z } from 'zod';
import { isValidDate } from '../../common/validation.js';

const dateSchema = z.string().trim().refine(isValidDate, 'Date must be valid YYYY-MM-DD');

export const hotelIdParamSchema = z.strictObject({ hotelId: z.uuid() });
export const idParamSchema = z.strictObject({ hotelId: z.uuid(), id: z.uuid() });

export const dateQuerySchema = z.strictObject({
  date: dateSchema.optional(),
});

export const availableRoomsQuerySchema = z.strictObject({
  reservationRoomId: z.uuid(),
  includeUpgrades: z.enum(['true', 'false']).optional(),
});

export const checkInSchema = z.strictObject({
  reservation_room_id: z.uuid(),
  room_id: z.uuid().optional(),
  allow_upgrade: z.boolean().default(false),
  allow_early_check_in: z.boolean().default(false),
  override_blacklist: z.boolean().default(false),
  override_reason: z.string().trim().max(300).optional(),
  registration_data: z.record(z.string(), z.unknown()).optional(),
  issue_keys: z.number().int().min(0).max(10).default(0),
});

export const walkInSchema = z
  .strictObject({
    room_type_id: z.uuid(),
    rate_plan_id: z.uuid(),
    room_id: z.uuid().optional(),
    check_out: dateSchema,
    adults: z.number().int().min(1).max(20).default(1),
    children: z.number().int().min(0).max(20).default(0),
    guest_id: z.uuid().nullable().optional(),
    contact_name: z.string().trim().min(1).max(150),
    contact_email: z.string().trim().toLowerCase().pipe(z.email()).nullable().optional(),
    contact_phone: z.string().trim().max(40).nullable().optional(),
    promo_code: z.string().trim().min(1).max(40).nullable().optional(),
    package_ids: z.array(z.uuid()).default([]),
    registration_data: z.record(z.string(), z.unknown()).optional(),
    issue_keys: z.number().int().min(0).max(10).default(1),
  });

export const checkOutSchema = z.strictObject({
  override_balance: z.boolean().default(false),
  override_reason: z.string().trim().max(300).optional(),
});

export const moveRoomSchema = z.strictObject({
  to_room_id: z.uuid(),
  reason: z.string().trim().min(1).max(500),
  move_type: z.enum(['same_type', 'upgrade', 'downgrade', 'maintenance']).default('same_type'),
  rate_adjustment: z.number().default(0),
  issue_keys: z.number().int().min(0).max(10).default(1),
});

export const extendStaySchema = z.strictObject({
  new_check_out: dateSchema,
});

export const shortenStaySchema = z.strictObject({
  new_check_out: dateSchema,
  reason: z.string().trim().max(500).optional(),
});

export const issueKeySchema = z.strictObject({
  card_ref: z.string().trim().max(100).optional(),
  count: z.number().int().min(1).max(10).default(1),
});

export const revokeKeySchema = z.strictObject({
  status: z.enum(['revoked', 'lost']).default('revoked'),
});

export const listRequestsQuerySchema = z.strictObject({
  status: z.enum(['open', 'assigned', 'in_progress', 'done', 'cancelled']).optional(),
  category: z.enum(['housekeeping', 'maintenance', 'amenity', 'wake_up', 'transport', 'food', 'other']).optional(),
});

export const createRequestSchema = z.strictObject({
  stay_id: z.uuid().nullable().optional(),
  room_id: z.uuid().nullable().optional(),
  guest_id: z.uuid().nullable().optional(),
  category: z.enum(['housekeeping', 'maintenance', 'amenity', 'wake_up', 'transport', 'food', 'other']),
  description: z.string().trim().min(1).max(1000),
  priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal'),
  assigned_to: z.uuid().nullable().optional(),
  due_at: z.string().datetime().nullable().optional(),
});

export const updateRequestSchema = z
  .strictObject({
    status: z.enum(['open', 'assigned', 'in_progress', 'done', 'cancelled']).optional(),
    priority: z.enum(['low', 'normal', 'high', 'urgent']).optional(),
    assigned_to: z.uuid().nullable().optional(),
    description: z.string().trim().min(1).max(1000).optional(),
    due_at: z.string().datetime().nullable().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: 'At least one field must be provided' });

export const createHandoverSchema = z.strictObject({
  note: z.string().trim().min(1).max(2000),
  priority: z.enum(['normal', 'important']).default('normal'),
});
