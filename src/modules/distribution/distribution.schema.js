import { z } from 'zod';
import { isValidDate } from '../../common/validation.js';

const uuid = z.string().uuid();
const dateStr = z.string().refine(isValidDate, { message: 'Invalid date (YYYY-MM-DD)' });

export const idParamSchema = z.strictObject({ id: uuid });
export const hotelIdParamSchema = z.strictObject({ hotelId: uuid });
export const hotelItemParamSchema = z.strictObject({ hotelId: uuid, id: uuid });
export const channelCodeParamSchema = z.strictObject({ channelCode: z.string().trim().min(1).max(60) });
export const publicHotelParamSchema = z.strictObject({ code: z.string().trim().min(2).max(20) });

export const createChannelSchema = z.strictObject({
  code: z.string().trim().min(1).max(60).transform((s) => s.toLowerCase()),
  name: z.string().trim().min(1).max(120),
  channel_type: z.enum(['ota', 'channel_manager', 'website', 'gds', 'metasearch']),
  adapter_key: z.string().trim().min(1).max(60).default('fake'),
  is_active: z.boolean().default(true),
});

export const updateChannelSchema = createChannelSchema.partial().refine(
  (v) => Object.keys(v).length > 0,
  { message: 'At least one field must be provided' }
);

export const createHotelChannelSchema = z.strictObject({
  channel_id: uuid,
  external_hotel_id: z.string().trim().max(120).nullable().optional(),
  credentials: z.record(z.string(), z.unknown()).default({}),
  status: z.enum(['inactive', 'testing', 'active', 'paused', 'error']).default('inactive'),
  sync_enabled: z.boolean().default(false),
  markup_type: z.enum(['percent', 'fixed']).default('percent'),
  markup_value: z.number().min(-100).max(999999).default(0),
  commission_percent: z.number().min(0).max(100).default(0),
  config: z.record(z.string(), z.unknown()).default({}),
});

export const updateHotelChannelSchema = createHotelChannelSchema.omit({ channel_id: true }).partial().refine(
  (v) => Object.keys(v).length > 0,
  { message: 'At least one field must be provided' }
);

export const roomMappingsSchema = z.strictObject({
  mappings: z.array(
    z.strictObject({
      room_type_id: uuid,
      external_room_code: z.string().trim().min(1).max(100),
    })
  ).max(200),
});

export const rateMappingsSchema = z.strictObject({
  mappings: z.array(
    z.strictObject({
      room_type_id: uuid,
      rate_plan_id: uuid,
      external_rate_code: z.string().trim().min(1).max(100),
      is_active: z.boolean().default(true),
    })
  ).max(500),
});

export const syncRequestSchema = z.strictObject({
  from: dateStr.optional(),
  to: dateStr.optional(),
  mode: z.enum(['delta', 'full']).default('delta'),
});

export const listChannelResQuerySchema = z.strictObject({
  status: z.enum(['received', 'imported', 'modified', 'cancelled', 'conflict', 'error']).optional(),
});

export const createApiKeySchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  scopes: z.array(z.enum(['search', 'quote', 'book'])).min(1).default(['search', 'quote', 'book']),
  allowed_origins: z.array(z.string().trim().min(1).max(200)).default([]),
  rate_limit_per_min: z.number().int().min(1).max(10000).default(120),
});

export const channelBookingWebhookSchema = z.strictObject({
  external_booking_id: z.string().trim().min(1).max(150),
  external_version: z.union([z.string(), z.number()]).transform(String).default('1'),
  action: z.enum(['new', 'modify', 'cancel']).default('new'),
  external_room_code: z.string().trim().min(1).max(100),
  external_rate_code: z.string().trim().min(1).max(100),
  check_in: dateStr,
  check_out: dateStr,
  adults: z.number().int().min(1).max(20).default(2),
  children: z.number().int().min(0).max(20).default(0),
  total_price: z.number().min(0).max(99999999).optional(),
  guest: z.strictObject({
    name: z.string().trim().min(1).max(150),
    email: z.string().trim().email().max(255).optional(),
    phone: z.string().trim().max(40).optional(),
  }),
});

export const publicAvailabilityQuerySchema = z.strictObject({
  checkIn: dateStr,
  checkOut: dateStr,
  adults: z.coerce.number().int().min(1).max(20).default(2),
  children: z.coerce.number().int().min(0).max(20).default(0),
});

export const publicQuoteSchema = z.strictObject({
  room_type_code: z.string().trim().min(1).max(50),
  rate_plan_code: z.string().trim().min(1).max(50),
  check_in: dateStr,
  check_out: dateStr,
  adults: z.number().int().min(1).max(20).default(2),
  children: z.number().int().min(0).max(20).default(0),
});

export const publicBookingSchema = z.strictObject({
  room_type_code: z.string().trim().min(1).max(50),
  rate_plan_code: z.string().trim().min(1).max(50),
  check_in: dateStr,
  check_out: dateStr,
  adults: z.number().int().min(1).max(20).default(2),
  children: z.number().int().min(0).max(20).default(0),
  contact_name: z.string().trim().min(1).max(150),
  contact_email: z.string().trim().email().max(255),
  contact_phone: z.string().trim().max(40).optional(),
});
