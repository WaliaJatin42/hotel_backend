import { z } from 'zod';

const uuid = z.string().uuid();

export const idParamSchema = z.strictObject({ id: uuid });
export const hotelIdParamSchema = z.strictObject({ hotelId: uuid });

export const stepSchema = z.strictObject({
  permission: z.string().trim().min(1).max(100).default('approval.decide'),
  role_id: uuid.nullable().optional(),
  min_approvals: z.number().int().min(1).max(10).default(1),
});

export const createPolicySchema = z.strictObject({
  hotel_id: uuid.nullable().optional(),
  action_key: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(150),
  conditions: z.record(z.string(), z.unknown()).default({}),
  steps: z.array(stepSchema).min(1).max(10),
  expires_after_hours: z.number().int().min(1).max(720).default(72),
  is_active: z.boolean().default(true),
});

export const updatePolicySchema = createPolicySchema.partial().refine(
  (v) => Object.keys(v).length > 0, { message: 'At least one field must be provided' }
);

export const listHotelApprovalsQuerySchema = z.strictObject({
  status: z.enum(['pending', 'approved', 'rejected', 'cancelled', 'expired', 'executed', 'failed']).optional(),
});

export const decisionSchema = z.strictObject({
  decision: z.enum(['approve', 'reject']),
  note: z.string().trim().max(500).optional(),
});

export const createRequestSchema = z.strictObject({
  hotel_id: uuid.nullable().optional(),
  action_key: z.string().trim().min(1).max(100),
  entity_type: z.string().trim().max(80).nullable().optional(),
  entity_id: z.string().trim().max(100).nullable().optional(),
  summary: z.string().trim().min(1).max(300),
  payload: z.record(z.string(), z.unknown()).default({}),
  amount: z.number().min(0).max(9999999999).nullable().optional(),
  reason: z.string().trim().max(500).nullable().optional(),
});
