import { z } from 'zod';
import { isValidDate } from '../../common/validation.js';

const uuid = z.string().uuid();
const dateStr = z.string().refine(isValidDate, { message: 'Invalid date (YYYY-MM-DD)' });
const isoDateTime = z.string().datetime({ offset: true });

export const hotelIdParamSchema = z.strictObject({ hotelId: uuid });
export const hotelItemParamSchema = z.strictObject({ hotelId: uuid, id: uuid });
export const outletItemParamSchema = z.strictObject({ hotelId: uuid, outletId: uuid });
export const orderItemParamSchema = z.strictObject({ hotelId: uuid, id: uuid, itemId: uuid });

// Outlets
export const createOutletSchema = z.strictObject({
  code: z.string().trim().min(1).max(30).transform((s) => s.toUpperCase()),
  name: z.string().trim().min(1).max(150),
  outlet_type: z.enum(['restaurant', 'bar', 'cafe', 'room_service', 'banquet']).default('restaurant'),
  charge_code_id: uuid.nullable().optional(),
  tax_applies_to: z.enum(['food', 'service', 'all']).default('food'),
  opening_hours: z.record(z.string(), z.unknown()).nullable().optional(),
  is_active: z.boolean().default(true),
});

export const updateOutletSchema = createOutletSchema.partial().refine(
  (v) => Object.keys(v).length > 0,
  { message: 'At least one field must be provided' }
);

// Stations
export const createStationSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  printer_ref: z.string().trim().max(100).nullable().optional(),
});

// Menu categories
export const createMenuCategorySchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  sort_order: z.number().int().min(0).max(10000).default(0),
});

export const updateMenuCategorySchema = createMenuCategorySchema.partial().refine(
  (v) => Object.keys(v).length > 0,
  { message: 'At least one field must be provided' }
);

// Menu items
export const createMenuItemSchema = z.strictObject({
  category_id: uuid.nullable().optional(),
  station_id: uuid.nullable().optional(),
  code: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(150),
  description: z.string().trim().max(1000).nullable().optional(),
  price: z.number().min(0).max(9999999999.99),
  dietary_tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  prep_minutes: z.number().int().min(0).max(480).nullable().optional(),
  is_available: z.boolean().default(true),
  sort_order: z.number().int().min(0).max(10000).default(0),
});

export const updateMenuItemSchema = createMenuItemSchema.partial().refine(
  (v) => Object.keys(v).length > 0,
  { message: 'At least one field must be provided' }
);

export const setItemModifierGroupsSchema = z.strictObject({
  group_ids: z.array(uuid).max(30),
});

// Modifier groups & modifiers
export const createModifierGroupSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  min_select: z.number().int().min(0).max(20).default(0),
  max_select: z.number().int().min(1).max(20).default(1),
}).refine((v) => v.max_select >= v.min_select, {
  message: 'max_select must be >= min_select',
});

export const createModifierSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  price_delta: z.number().min(-999999).max(999999).default(0),
});

// Dining tables
export const createDiningTableSchema = z.strictObject({
  table_no: z.string().trim().min(1).max(20),
  seats: z.number().int().min(1).max(100).default(2),
  section: z.string().trim().max(80).nullable().optional(),
});

export const updateDiningTableSchema = createDiningTableSchema.partial().refine(
  (v) => Object.keys(v).length > 0,
  { message: 'At least one field must be provided' }
);

// POS orders
export const listOrdersQuerySchema = z.strictObject({
  outletId: uuid.optional(),
  status: z.enum(['open', 'billed', 'paid', 'posted_to_room', 'void']).optional(),
  businessDate: dateStr.optional(),
  stayId: uuid.optional(),
});

export const createOrderSchema = z.strictObject({
  outlet_id: uuid,
  order_type: z.enum(['dine_in', 'takeaway', 'room_service', 'banquet']),
  table_id: uuid.nullable().optional(),
  stay_id: uuid.nullable().optional(),
  room_id: uuid.nullable().optional(),
  guest_id: uuid.nullable().optional(),
  covers: z.number().int().min(1).max(500).default(1),
  notes: z.string().trim().max(500).nullable().optional(),
}).refine((v) => v.order_type !== 'dine_in' || Boolean(v.table_id), {
  message: 'dine_in orders require table_id',
});

export const addOrderItemSchema = z.strictObject({
  menu_item_id: uuid,
  quantity: z.number().positive().max(999).default(1),
  modifier_ids: z.array(uuid).max(30).default([]),
  notes: z.string().trim().max(300).nullable().optional(),
});

export const updateOrderItemSchema = z.strictObject({
  quantity: z.number().positive().max(999).optional(),
  notes: z.string().trim().max(300).nullable().optional(),
}).refine((v) => Object.keys(v).length > 0, {
  message: 'At least one field must be provided',
});

export const voidOrderItemSchema = z.strictObject({
  reason: z.string().trim().min(1).max(300),
});

export const discountOrderSchema = z.strictObject({
  amount: z.number().min(0).max(9999999999.99).optional(),
  percent: z.number().min(0).max(100).optional(),
  reason: z.string().trim().min(1).max(300),
}).refine((v) => (v.amount !== undefined) !== (v.percent !== undefined), {
  message: 'Provide exactly one of amount or percent',
});

export const settleOrderSchema = z.strictObject({
  method: z.enum(['cash', 'card', 'upi', 'bank_transfer', 'company_account', 'other']).default('cash'),
  gateway: z.string().trim().max(50).optional(),
  card_brand: z.string().trim().max(40).optional(),
  card_last4: z.string().regex(/^\d{4}$/).optional(),
  idempotency_key: z.string().trim().min(1).max(100).optional(),
});

export const chargeToRoomSchema = z.strictObject({
  stay_id: uuid,
});

export const splitOrderSchema = z.strictObject({
  item_ids: z.array(uuid).min(1).max(100),
  covers: z.number().int().min(1).max(500).default(1),
});

export const transferTableSchema = z.strictObject({
  to_table_id: uuid,
});

// Kitchen KOTs
export const listKotsQuerySchema = z.strictObject({
  stationId: uuid.optional(),
  outletId: uuid.optional(),
  status: z.enum(['pending', 'preparing', 'ready', 'served', 'cancelled']).optional(),
});

export const updateKotSchema = z.strictObject({
  status: z.enum(['pending', 'preparing', 'ready', 'served', 'cancelled']),
});

// Table reservations
export const listTableReservationsQuerySchema = z.strictObject({
  outletId: uuid.optional(),
  status: z.enum(['booked', 'seated', 'completed', 'cancelled', 'no_show']).optional(),
  from: isoDateTime.optional(),
  to: isoDateTime.optional(),
});

export const createTableReservationSchema = z.strictObject({
  outlet_id: uuid,
  table_id: uuid.nullable().optional(),
  guest_id: uuid.nullable().optional(),
  contact_name: z.string().trim().min(1).max(150),
  contact_phone: z.string().trim().max(40).nullable().optional(),
  party_size: z.number().int().min(1).max(200),
  starts_at: isoDateTime,
  ends_at: isoDateTime,
  notes: z.string().trim().max(500).nullable().optional(),
}).refine((v) => new Date(v.ends_at) > new Date(v.starts_at), {
  message: 'ends_at must be after starts_at',
});

export const updateTableReservationSchema = z.strictObject({
  table_id: uuid.nullable().optional(),
  party_size: z.number().int().min(1).max(200).optional(),
  starts_at: isoDateTime.optional(),
  ends_at: isoDateTime.optional(),
  status: z.enum(['booked', 'seated', 'completed', 'cancelled', 'no_show']).optional(),
  notes: z.string().trim().max(500).nullable().optional(),
}).refine((v) => Object.keys(v).length > 0, {
  message: 'At least one field must be provided',
});

// Banquet halls & events
export const createBanquetHallSchema = z.strictObject({
  name: z.string().trim().min(1).max(150),
  capacity: z.number().int().min(1).max(10000),
});

export const updateBanquetHallSchema = createBanquetHallSchema.partial().refine(
  (v) => Object.keys(v).length > 0,
  { message: 'At least one field must be provided' }
);

export const listBanquetEventsQuerySchema = z.strictObject({
  hallId: uuid.optional(),
  status: z.enum(['enquiry', 'tentative', 'confirmed', 'completed', 'cancelled']).optional(),
});

export const createBanquetEventSchema = z.strictObject({
  hall_id: uuid,
  name: z.string().trim().min(1).max(200),
  guest_id: uuid.nullable().optional(),
  company_id: uuid.nullable().optional(),
  starts_at: isoDateTime,
  ends_at: isoDateTime,
  expected_guests: z.number().int().min(1).max(10000),
  status: z.enum(['enquiry', 'tentative', 'confirmed', 'completed', 'cancelled']).default('tentative'),
  menu_package: z.record(z.string(), z.unknown()).nullable().optional(),
  quoted_amount: z.number().min(0).max(9999999999.99).default(0),
  deposit_amount: z.number().min(0).max(9999999999.99).default(0),
  notes: z.string().trim().max(1000).nullable().optional(),
}).refine((v) => new Date(v.ends_at) > new Date(v.starts_at), {
  message: 'ends_at must be after starts_at',
});

export const updateBanquetEventSchema = z.strictObject({
  hall_id: uuid.optional(),
  name: z.string().trim().min(1).max(200).optional(),
  starts_at: isoDateTime.optional(),
  ends_at: isoDateTime.optional(),
  expected_guests: z.number().int().min(1).max(10000).optional(),
  status: z.enum(['enquiry', 'tentative', 'confirmed', 'completed', 'cancelled']).optional(),
  menu_package: z.record(z.string(), z.unknown()).nullable().optional(),
  quoted_amount: z.number().min(0).max(9999999999.99).optional(),
  deposit_amount: z.number().min(0).max(9999999999.99).optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
}).refine((v) => Object.keys(v).length > 0, {
  message: 'At least one field must be provided',
});
