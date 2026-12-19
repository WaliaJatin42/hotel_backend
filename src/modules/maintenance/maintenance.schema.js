import { z } from 'zod';
import { isValidDate } from '../../common/validation.js';

const uuid = z.string().uuid();
const dateStr = z.string().refine(isValidDate, { message: 'Invalid date (YYYY-MM-DD)' });

export const idParamSchema = z.strictObject({
  id: uuid,
});

export const hotelIdParamSchema = z.strictObject({
  hotelId: uuid,
});

export const hotelItemParamSchema = z.strictObject({
  hotelId: uuid,
  id: uuid,
});

// Vendors (group-level)
export const createVendorSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  category: z.string().trim().max(100).nullable().optional(),
  contact_name: z.string().trim().max(150).nullable().optional(),
  email: z.string().trim().email().max(255).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  address: z.string().trim().max(500).nullable().optional(),
  tax_registration_no: z.string().trim().max(100).nullable().optional(),
  payment_terms_days: z.number().int().min(0).max(365).default(0),
  is_active: z.boolean().default(true),
});

export const updateVendorSchema = createVendorSchema.partial().refine(
  (v) => Object.keys(v).length > 0,
  { message: 'At least one field must be provided' }
);

export const listVendorsQuerySchema = z.strictObject({
  category: z.string().trim().max(100).optional(),
  active_only: z.enum(['true', 'false']).optional(),
});

// Assets
export const createAssetSchema = z.strictObject({
  asset_tag: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(200),
  category: z.string().trim().max(100).nullable().optional(),
  room_id: uuid.nullable().optional(),
  location: z.string().trim().max(200).nullable().optional(),
  manufacturer: z.string().trim().max(150).nullable().optional(),
  model: z.string().trim().max(150).nullable().optional(),
  serial_no: z.string().trim().max(150).nullable().optional(),
  purchase_date: dateStr.nullable().optional(),
  purchase_cost: z.number().min(0).max(9999999999.99).nullable().optional(),
  warranty_expiry: dateStr.nullable().optional(),
  vendor_id: uuid.nullable().optional(),
  status: z.enum(['active', 'under_repair', 'retired']).default('active'),
  notes: z.string().trim().max(1000).nullable().optional(),
});

export const updateAssetSchema = createAssetSchema.partial().refine(
  (v) => Object.keys(v).length > 0,
  { message: 'At least one field must be provided' }
);

export const listAssetsQuerySchema = z.strictObject({
  status: z.enum(['active', 'under_repair', 'retired']).optional(),
  roomId: uuid.optional(),
  category: z.string().trim().max(100).optional(),
});

export const warrantyAlertQuerySchema = z.strictObject({
  days: z.coerce.number().int().min(1).max(365).default(30),
});

// PM Schedules
export const createPmScheduleSchema = z.strictObject({
  asset_id: uuid.nullable().optional(),
  room_id: uuid.nullable().optional(),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(1000).nullable().optional(),
  category: z.enum(['plumbing', 'electrical', 'hvac', 'furniture', 'it', 'civil', 'general']).default('general'),
  frequency_unit: z.enum(['day', 'week', 'month', 'year']),
  frequency_value: z.number().int().min(1).max(1000),
  next_due_date: dateStr,
  lead_days: z.number().int().min(0).max(90).default(3),
  default_priority: z.enum(['low', 'normal', 'high', 'critical']).default('normal'),
  assigned_to: uuid.nullable().optional(),
  checklist: z.array(z.string().trim().min(1).max(200)).max(100).nullable().optional(),
  is_active: z.boolean().default(true),
});

export const updatePmScheduleSchema = createPmScheduleSchema.partial().refine(
  (v) => Object.keys(v).length > 0,
  { message: 'At least one field must be provided' }
);

// Work Orders
export const listWorkOrdersQuerySchema = z.strictObject({
  status: z.enum(['open', 'assigned', 'in_progress', 'on_hold', 'completed', 'verified', 'cancelled']).optional(),
  priority: z.enum(['low', 'normal', 'high', 'critical']).optional(),
  assignedTo: uuid.optional(),
  roomId: uuid.optional(),
  assetId: uuid.optional(),
});

export const createWorkOrderSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).nullable().optional(),
  source: z.enum(['guest_request', 'housekeeping', 'staff', 'preventive', 'inspection']).default('staff'),
  source_ref: z.string().trim().max(200).nullable().optional(),
  room_id: uuid.nullable().optional(),
  asset_id: uuid.nullable().optional(),
  location: z.string().trim().max(200).nullable().optional(),
  category: z.enum(['plumbing', 'electrical', 'hvac', 'furniture', 'it', 'civil', 'general']).default('general'),
  priority: z.enum(['low', 'normal', 'high', 'critical']).default('normal'),
  assigned_to: uuid.nullable().optional(),
  vendor_id: uuid.nullable().optional(),
  due_at: z.string().datetime({ offset: true }).nullable().optional(),
  blocks_room: z.boolean().optional(),
  block_from: dateStr.optional(),
  block_to: dateStr.optional(),
  override_in_house: z.boolean().optional(),
}).refine(
  (v) => !v.blocks_room || (v.room_id && v.block_from && v.block_to && v.block_to >= v.block_from),
  { message: 'blocks_room requires room_id, block_from, and block_to (>= block_from)' }
);

export const updateWorkOrderSchema = z.strictObject({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  room_id: uuid.nullable().optional(),
  asset_id: uuid.nullable().optional(),
  location: z.string().trim().max(200).nullable().optional(),
  category: z.enum(['plumbing', 'electrical', 'hvac', 'furniture', 'it', 'civil', 'general']).optional(),
  priority: z.enum(['low', 'normal', 'high', 'critical']).optional(),
  due_at: z.string().datetime({ offset: true }).nullable().optional(),
  labour_minutes: z.number().int().min(0).max(100000).optional(),
  cost_labour: z.number().min(0).max(9999999999.99).optional(),
  cost_vendor: z.number().min(0).max(9999999999.99).optional(),
  resolution_notes: z.string().trim().max(2000).nullable().optional(),
  blocks_room: z.boolean().optional(),
  block_from: dateStr.optional(),
  block_to: dateStr.optional(),
  override_in_house: z.boolean().optional(),
}).refine((v) => Object.keys(v).length > 0, {
  message: 'At least one field must be provided',
});

export const assignWorkOrderSchema = z.strictObject({
  assigned_to: uuid.nullable().optional(),
  vendor_id: uuid.nullable().optional(),
  comment: z.string().trim().max(500).optional(),
}).refine((v) => v.assigned_to !== undefined || v.vendor_id !== undefined, {
  message: 'Provide assigned_to or vendor_id',
});

export const holdWorkOrderSchema = z.strictObject({
  reason: z.string().trim().min(1).max(500),
});

export const completeWorkOrderSchema = z.strictObject({
  resolution_notes: z.string().trim().max(2000).optional(),
  labour_minutes: z.number().int().min(0).max(100000).optional(),
  cost_labour: z.number().min(0).max(9999999999.99).optional(),
  cost_vendor: z.number().min(0).max(9999999999.99).optional(),
});

export const verifyWorkOrderSchema = z.strictObject({
  comment: z.string().trim().max(500).optional(),
});

export const cancelWorkOrderSchema = z.strictObject({
  reason: z.string().trim().min(1).max(500),
});

export const commentWorkOrderSchema = z.strictObject({
  comment: z.string().trim().min(1).max(1000),
});

export const addWorkOrderPartSchema = z.strictObject({
  description: z.string().trim().min(1).max(300),
  stock_item_id: uuid.nullable().optional(),
  quantity: z.number().positive().max(100000).default(1),
  unit_cost: z.number().min(0).max(9999999999.99).default(0),
});
