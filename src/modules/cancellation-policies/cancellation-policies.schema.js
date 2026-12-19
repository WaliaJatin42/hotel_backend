import { z } from 'zod';

const ruleSchema = z
  .strictObject({
    hours_before: z.number().int().min(0).max(8760),
    penalty: z.enum(['none', 'first_night', 'percent', 'full_stay', 'fixed']),
    value: z.number().min(0).optional(),
  })
  .refine(
    (rule) => {
      if (rule.penalty === 'percent') return rule.value !== undefined && rule.value <= 100;
      if (rule.penalty === 'fixed') return rule.value !== undefined;
      return rule.value === undefined;
    },
    { message: 'value is required for percent (0-100) and fixed penalties only' }
  );

const rulesArraySchema = z
  .array(ruleSchema)
  .min(1)
  .refine(
    (rules) => {
      for (let i = 1; i < rules.length; i += 1) {
        if (rules[i].hours_before >= rules[i - 1].hours_before) {
          return false;
        }
      }
      return true;
    },
    { message: 'rules must be strictly ordered descending by hours_before' }
  );

export const hotelIdParamSchema = z.strictObject({ hotelId: z.uuid() });
export const policyIdParamSchema = z.strictObject({ hotelId: z.uuid(), id: z.uuid() });

export const createPolicySchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1000).nullable().optional(),
  rules: rulesArraySchema,
  is_active: z.boolean().default(true),
});

export const updatePolicySchema = z
  .strictObject({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(1000).nullable().optional(),
    rules: rulesArraySchema.optional(),
    is_active: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided',
  });
