import { z } from 'zod';

const categorySchema = z.enum([
  'room', 'food', 'beverage', 'laundry', 'spa', 'minibar',
  'transport', 'fee', 'tax', 'payment', 'adjustment', 'other',
]);
const taxAppliesSchema = z.enum(['room', 'food', 'service', 'all']).nullable().optional();

export const hotelIdParamSchema = z.strictObject({ hotelId: z.uuid() });
export const idParamSchema = z.strictObject({ hotelId: z.uuid(), id: z.uuid() });
export const entryIdParamSchema = z.strictObject({
  hotelId: z.uuid(),
  id: z.coerce.number().int().positive(),
});
export const webhookParamSchema = z.strictObject({ gateway: z.string().trim().min(1).max(40) });

export const createChargeCodeSchema = z.strictObject({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_]{2,30}$/),
  name: z.string().trim().min(1).max(120),
  category: categorySchema,
  tax_applies_to: taxAppliesSchema,
  department: z.string().trim().max(80).nullable().optional(),
  is_active: z.boolean().default(true),
});

export const updateChargeCodeSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(120).optional(),
    category: categorySchema.optional(),
    tax_applies_to: taxAppliesSchema,
    department: z.string().trim().max(80).nullable().optional(),
    is_active: z.boolean().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: 'At least one field must be provided' });

export const listFoliosQuerySchema = z.strictObject({
  stayId: z.uuid().optional(),
  reservationId: z.uuid().optional(),
  status: z.enum(['open', 'settled', 'closed']).optional(),
});

export const createFolioSchema = z.strictObject({
  folio_type: z.enum(['guest', 'master', 'city_ledger']).default('guest'),
  reservation_id: z.uuid().nullable().optional(),
  stay_id: z.uuid().nullable().optional(),
  guest_id: z.uuid().nullable().optional(),
  company_id: z.uuid().nullable().optional(),
});

export const postChargeSchema = z.strictObject({
  charge_code_id: z.uuid(),
  description: z.string().trim().max(300).optional(),
  quantity: z.number().positive().max(1000).default(1),
  unit_amount: z.number().positive(),
  source: z.string().trim().max(40).default('manual'),
  source_ref: z.string().trim().max(100).optional(),
});

export const postAdjustmentSchema = z.strictObject({
  amount: z.number().refine((v) => v !== 0, 'amount must be non-zero'),
  reason: z.string().trim().min(1).max(500),
  charge_code_id: z.uuid().optional(),
});

export const transferFolioSchema = z.strictObject({
  to_folio_id: z.uuid(),
  amount: z.number().positive(),
  description: z.string().trim().min(1).max(300),
});

export const voidEntrySchema = z.strictObject({
  reason: z.string().trim().min(1).max(500),
});

export const createPaymentSchema = z.strictObject({
  folio_id: z.uuid().nullable().optional(),
  reservation_id: z.uuid().nullable().optional(),
  method: z.enum(['cash', 'card', 'upi', 'bank_transfer', 'company_account', 'other']),
  kind: z.enum(['payment', 'deposit', 'preauth']).default('payment'),
  amount: z.number().positive(),
  gateway: z.string().trim().max(40).optional(),
  card_brand: z.string().trim().max(30).optional(),
  card_last4: z.string().trim().regex(/^\d{4}$/).optional(),
});

export const createRefundSchema = z.strictObject({
  amount: z.number().positive(),
  reason: z.string().trim().min(1).max(500),
});

export const issueInvoiceSchema = z.strictObject({
  bill_to_name: z.string().trim().min(1).max(200),
  bill_to_tax_no: z.string().trim().max(100).nullable().optional(),
  bill_to_address: z.string().trim().max(500).nullable().optional(),
  prefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{1,12}$/).default('INV'),
});

export const creditNoteSchema = z.strictObject({
  reason: z.string().trim().min(1).max(500),
  prefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{1,12}$/).default('CN'),
});
