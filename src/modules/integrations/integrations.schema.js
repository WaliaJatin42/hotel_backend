import { z } from 'zod';
import { isValidDate } from '../../common/validation.js';

const uuid = z.string().uuid();
const dateStr = z.string().refine(isValidDate, { message: 'Invalid date (YYYY-MM-DD)' });

export const idParamSchema = z.strictObject({ id: uuid });
export const hotelIdParamSchema = z.strictObject({ hotelId: uuid });
export const hotelItemParamSchema = z.strictObject({ hotelId: uuid, id: uuid });

export const createIntegrationSchema = z.strictObject({
  integration_type: z.enum(['accounting', 'statutory', 'door_lock', 'payment_gateway', 'other']),
  provider: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(150),
  config: z.record(z.string(), z.unknown()).default({}),
  secrets: z.record(z.string(), z.unknown()).default({}),
  status: z.enum(['inactive', 'active', 'error', 'paused']).default('inactive'),
});

export const updateIntegrationSchema = createIntegrationSchema.partial().refine(
  (v) => Object.keys(v).length > 0,
  { message: 'At least one field must be provided' }
);

export const accountMapsSchema = z.strictObject({
  maps: z.array(
    z.strictObject({
      source_type: z.enum(['charge_code', 'tax_rule', 'payment_method', 'adjustment']),
      source_key: z.string().trim().min(1).max(100),
      account_code: z.string().trim().min(1).max(80),
      account_name: z.string().trim().max(150).nullable().optional(),
      side: z.enum(['debit', 'credit', 'auto']).default('auto'),
    })
  ).max(500),
});

export const accountingPreviewQuerySchema = z.strictObject({
  integrationId: uuid,
  from: dateStr,
  to: dateStr,
}).refine((v) => v.to >= v.from, { message: 'to must be >= from' });

export const accountingExportSchema = z.strictObject({
  integration_id: uuid,
  from: dateStr,
  to: dateStr,
  format: z.enum(['generic_csv', 'qbo_csv', 'tally_xml']).default('generic_csv'),
  balancing_account_code: z.string().trim().min(1).max(80).default('GUEST_LEDGER'),
}).refine((v) => v.to >= v.from, { message: 'to must be >= from' });

export const listStatutoryQuerySchema = z.strictObject({
  status: z.enum(['pending', 'ready', 'submitted', 'accepted', 'rejected', 'not_required']).optional(),
});

export const submitStatutorySchema = z.strictObject({
  reference_no: z.string().trim().min(1).max(120).optional(),
});

export const createLockAgentSchema = z.strictObject({
  integration_id: uuid.nullable().optional(),
  name: z.string().trim().min(1).max(120),
});

export const createLockCommandSchema = z.strictObject({
  agent_id: uuid.nullable().optional(),
  stay_id: uuid.nullable().optional(),
  room_id: uuid,
  key_card_id: uuid.nullable().optional(),
  command: z.enum(['encode', 'revoke', 'extend', 'master']),
  valid_from: z.string().datetime({ offset: true }).nullable().optional(),
  valid_until: z.string().datetime({ offset: true }).nullable().optional(),
});

export const completeLockCommandSchema = z.strictObject({
  success: z.boolean(),
  card_ref: z.string().trim().max(120).optional(),
  error: z.string().trim().max(500).optional(),
});

export const listLockCommandsQuerySchema = z.strictObject({
  status: z.enum(['queued', 'sent', 'done', 'failed', 'cancelled']).optional(),
});

export const createWebhookSubscriptionSchema = z.strictObject({
  hotel_id: uuid.nullable().optional(),
  name: z.string().trim().min(1).max(150),
  url: z.string().trim().url().max(500),
  event_types: z.array(z.string().trim().min(1).max(100)).min(1).max(50),
  is_active: z.boolean().default(true),
});

export const updateWebhookSubscriptionSchema = createWebhookSubscriptionSchema.partial().refine(
  (v) => Object.keys(v).length > 0,
  { message: 'At least one field must be provided' }
);
