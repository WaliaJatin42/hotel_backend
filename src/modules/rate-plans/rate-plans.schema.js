import { z } from 'zod';
import { isValidDate } from '../../common/validation.js';

const dateSchema = z.string().trim().refine(isValidDate, 'Date must be valid YYYY-MM-DD');

export const hotelIdParamSchema = z.strictObject({ hotelId: z.uuid() });
export const ratePlanIdParamSchema = z.strictObject({ hotelId: z.uuid(), id: z.uuid() });

export const createRatePlanSchema = z
  .strictObject({
    code: z.string().trim().min(1).max(30),
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(1000).nullable().optional(),
    meal_plan: z.enum(['EP', 'CP', 'MAP', 'AP']).default('EP'),
    parent_rate_plan_id: z.uuid().nullable().optional(),
    derive_type: z.enum(['percent', 'fixed']).nullable().optional(),
    derive_value: z.number().finite().nullable().optional(),
    cancellation_policy_id: z.uuid().nullable().optional(),
    is_refundable: z.boolean().default(true),
    min_los: z.number().int().min(1).max(365).default(1),
    max_los: z.number().int().min(1).max(365).nullable().optional(),
    advance_purchase_days: z.number().int().min(0).max(365).default(0),
    is_public: z.boolean().default(true),
    valid_from: dateSchema.nullable().optional(),
    valid_to: dateSchema.nullable().optional(),
    is_active: z.boolean().default(true),
  })
  .refine(
    (d) => {
      const hasParent = d.parent_rate_plan_id != null;
      const hasType = d.derive_type != null;
      const hasVal = d.derive_value != null;
      return (hasParent && hasType && hasVal) || (!hasParent && !hasType && !hasVal);
    },
    { message: 'parent_rate_plan_id, derive_type, and derive_value must all be set or all null' }
  )
  .refine((d) => d.max_los == null || d.max_los >= d.min_los, {
    message: 'max_los must be greater than or equal to min_los',
  })
  .refine((d) => !d.valid_from || !d.valid_to || d.valid_to >= d.valid_from, {
    message: 'valid_to must be on or after valid_from',
  });

export const updateRatePlanSchema = z
  .strictObject({
    code: z.string().trim().min(1).max(30).optional(),
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(1000).nullable().optional(),
    meal_plan: z.enum(['EP', 'CP', 'MAP', 'AP']).optional(),
    parent_rate_plan_id: z.uuid().nullable().optional(),
    derive_type: z.enum(['percent', 'fixed']).nullable().optional(),
    derive_value: z.number().finite().nullable().optional(),
    cancellation_policy_id: z.uuid().nullable().optional(),
    is_refundable: z.boolean().optional(),
    min_los: z.number().int().min(1).max(365).optional(),
    max_los: z.number().int().min(1).max(365).nullable().optional(),
    advance_purchase_days: z.number().int().min(0).max(365).optional(),
    is_public: z.boolean().optional(),
    valid_from: dateSchema.nullable().optional(),
    valid_to: dateSchema.nullable().optional(),
    is_active: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided',
  });

export const replaceRatePlanRoomTypesSchema = z.strictObject({
  roomTypeIds: z.array(z.uuid()),
});
