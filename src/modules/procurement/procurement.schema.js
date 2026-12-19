import { z } from 'zod';
import { isValidDate } from '../../common/validation.js';

const uuid = z.string().uuid();
const dateStr = z.string().refine(isValidDate, { message: 'Invalid date (YYYY-MM-DD)' });

export const idParamSchema = z.strictObject({ id: uuid });
export const hotelIdParamSchema = z.strictObject({ hotelId: uuid });
export const hotelItemParamSchema = z.strictObject({ hotelId: uuid, id: uuid });

// Stock items (group-wide)
export const createStockItemSchema = z.strictObject({
  sku: z.string().trim().min(1).max(60).transform((s) => s.toUpperCase()),
  name: z.string().trim().min(1).max(200),
  category: z.string().trim().max(100).nullable().optional(),
  base_uom: z.string().trim().min(1).max(20).transform((s) => s.toLowerCase()),
  is_perishable: z.boolean().default(false),
  is_active: z.boolean().default(true),
});

export const updateStockItemSchema = createStockItemSchema.partial().refine(
  (v) => Object.keys(v).length > 0,
  { message: 'At least one field must be provided' }
);

export const listStockItemsQuerySchema = z.strictObject({
  q: z.string().trim().max(100).optional(),
  category: z.string().trim().max(100).optional(),
  active_only: z.enum(['true', 'false']).optional(),
});

export const setConversionsSchema = z.strictObject({
  conversions: z.array(
    z.strictObject({
      uom: z.string().trim().min(1).max(30).transform((s) => s.toLowerCase()),
      factor: z.number().positive().max(10000000),
    })
  ).max(50),
});

export const upsertSupplierItemSchema = z.strictObject({
  vendor_id: uuid,
  vendor_sku: z.string().trim().max(80).nullable().optional(),
  purchase_uom: z.string().trim().max(30).nullable().optional(),
  last_price: z.number().min(0).max(9999999999).nullable().optional(),
  lead_days: z.number().int().min(0).max(365).nullable().optional(),
});

// Stores
export const createStoreSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  store_type: z.enum(['main', 'kitchen', 'bar', 'housekeeping', 'engineering', 'other']).default('main'),
  is_active: z.boolean().default(true),
});

export const updateStoreSchema = createStoreSchema.partial().refine(
  (v) => Object.keys(v).length > 0,
  { message: 'At least one field must be provided' }
);

export const setReorderLevelsSchema = z.strictObject({
  item_id: uuid,
  reorder_level: z.number().min(0).max(999999999),
  par_level: z.number().min(0).max(999999999).default(0),
});

// Stock levels & movements
export const listStockLevelsQuerySchema = z.strictObject({
  storeId: uuid.optional(),
  low: z.enum(['true', 'false']).optional(),
});

export const listStockMovementsQuerySchema = z.strictObject({
  storeId: uuid.optional(),
  itemId: uuid.optional(),
  from: dateStr.optional(),
  to: dateStr.optional(),
});

export const issueStockSchema = z.strictObject({
  store_id: uuid,
  department: z.string().trim().max(100).nullable().optional(),
  reason: z.string().trim().max(300).nullable().optional(),
  items: z.array(
    z.strictObject({
      item_id: uuid,
      quantity: z.number().positive().max(999999999),
      uom: z.string().trim().min(1).max(30).optional(),
    })
  ).min(1).max(100),
});

export const adjustStockSchema = z.strictObject({
  store_id: uuid,
  item_id: uuid,
  movement_type: z.enum(['adjustment', 'wastage', 'return']).default('adjustment'),
  quantity: z.number().refine((n) => n !== 0, { message: 'Quantity cannot be zero' }),
  unit_cost: z.number().min(0).max(9999999999).optional(),
  uom: z.string().trim().min(1).max(30).optional(),
  reason: z.string().trim().min(1).max(500),
});

export const createTransferSchema = z.strictObject({
  from_store_id: uuid,
  to_store_id: uuid,
  items: z.array(
    z.strictObject({
      item_id: uuid,
      quantity: z.number().positive().max(999999999),
      uom: z.string().trim().min(1).max(30).optional(),
    })
  ).min(1).max(100),
}).refine((v) => v.from_store_id !== v.to_store_id, {
  message: 'from_store_id and to_store_id must differ',
});

// Stock counts
export const createStockCountSchema = z.strictObject({
  store_id: uuid,
});

export const enterStockCountLinesSchema = z.strictObject({
  lines: z.array(
    z.strictObject({
      item_id: uuid,
      counted_quantity: z.number().min(0).max(999999999),
    })
  ).min(1).max(500),
  submit: z.boolean().default(false),
});

export const postStockCountSchema = z.strictObject({
  reason: z.string().trim().min(1).max(300).default('Stock count variance'),
});

// Requisitions
export const createRequisitionSchema = z.strictObject({
  store_id: uuid,
  department: z.string().trim().max(100).nullable().optional(),
  needed_by: dateStr.nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  items: z.array(
    z.strictObject({
      item_id: uuid,
      quantity: z.number().positive().max(999999999),
      uom: z.string().trim().min(1).max(30),
    })
  ).min(1).max(100),
});

export const updateRequisitionSchema = z.strictObject({
  status: z.enum(['draft', 'submitted', 'rejected']).optional(),
  needed_by: dateStr.nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
}).refine((v) => Object.keys(v).length > 0, {
  message: 'At least one field must be provided',
});

// Purchase Orders
export const listPosQuerySchema = z.strictObject({
  status: z.enum([
    'draft', 'pending_approval', 'approved', 'sent',
    'partially_received', 'received', 'closed', 'cancelled',
  ]).optional(),
  vendorId: uuid.optional(),
});

export const createPoSchema = z.strictObject({
  vendor_id: uuid,
  store_id: uuid,
  requisition_id: uuid.nullable().optional(),
  expected_date: dateStr.nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  items: z.array(
    z.strictObject({
      item_id: uuid,
      quantity: z.number().positive().max(999999999),
      uom: z.string().trim().min(1).max(30),
      unit_price: z.number().min(0).max(9999999999),
      tax_percent: z.number().min(0).max(100).default(0),
    })
  ).min(1).max(100),
});

export const updatePoSchema = z.strictObject({
  expected_date: dateStr.nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  status: z.enum(['draft', 'pending_approval', 'closed']).optional(),
}).refine((v) => Object.keys(v).length > 0, {
  message: 'At least one field must be provided',
});

// Goods Receipts
export const createGrnSchema = z.strictObject({
  po_id: uuid.nullable().optional(),
  vendor_id: uuid,
  store_id: uuid,
  supplier_invoice_no: z.string().trim().max(100).nullable().optional(),
  items: z.array(
    z.strictObject({
      po_item_id: uuid.nullable().optional(),
      item_id: uuid,
      quantity: z.number().positive().max(999999999),
      uom: z.string().trim().min(1).max(30).optional(),
      unit_cost: z.number().min(0).max(9999999999),
      batch_no: z.string().trim().max(80).nullable().optional(),
      expiry_date: dateStr.nullable().optional(),
    })
  ).min(1).max(100),
});

// Recipes
export const createRecipeSchema = z.strictObject({
  menu_item_id: uuid,
  yield_portions: z.number().positive().max(10000).default(1),
  items: z.array(
    z.strictObject({
      item_id: uuid,
      quantity: z.number().positive().max(999999999),
    })
  ).min(1).max(100),
});

export const updateRecipeSchema = z.strictObject({
  yield_portions: z.number().positive().max(10000).optional(),
  items: z.array(
    z.strictObject({
      item_id: uuid,
      quantity: z.number().positive().max(999999999),
    })
  ).min(1).max(100).optional(),
}).refine((v) => Object.keys(v).length > 0, {
  message: 'At least one field must be provided',
});

export const expiryQuerySchema = z.strictObject({
  days: z.coerce.number().int().min(1).max(365).default(30),
});

export const valuationQuerySchema = z.strictObject({
  storeId: uuid.optional(),
});
