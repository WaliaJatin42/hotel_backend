import { z } from 'zod';
import { isValidDate } from '../../common/validation.js';

const dateSchema = z.string().trim().refine(isValidDate, 'Date must be valid YYYY-MM-DD');
const appliesToSchema = z.enum(['room', 'food', 'service', 'all']);

export const hotelIdParamSchema = z.strictObject({
  hotelId: z.uuid(),
});

export const taxRuleIdParamSchema = z.strictObject({
  hotelId: z.uuid(),
  id: z.uuid(),
});

export const listTaxRulesQuerySchema = z.strictObject({
  applies_to: appliesToSchema.optional(),
  effective_on: dateSchema.optional(),
});

export const createTaxRuleSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(100),
    rate_percent: z.number().min(0).max(100),
    applies_to: appliesToSchema.default('room'),
    min_amount: z.number().min(0).nullable().optional(),
    max_amount: z.number().min(0).nullable().optional(),
    is_inclusive: z.boolean().default(false),
    valid_from: dateSchema,
    valid_to: dateSchema.nullable().optional(),
  })
  .refine(
    (data) => !data.valid_to || data.valid_to >= data.valid_from,
    { message: 'valid_to must be on or after valid_from' }
  )
  .refine(
    (data) =>
      data.min_amount === undefined ||
      data.min_amount === null ||
      data.max_amount === undefined ||
      data.max_amount === null ||
      data.max_amount >= data.min_amount,
    { message: 'max_amount must be greater than or equal to min_amount' }
  );

export const updateTaxRuleSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(100).optional(),
    rate_percent: z.number().min(0).max(100).optional(),
    applies_to: appliesToSchema.optional(),
    min_amount: z.number().min(0).nullable().optional(),
    max_amount: z.number().min(0).nullable().optional(),
    is_inclusive: z.boolean().optional(),
    valid_from: dateSchema.optional(),
    valid_to: dateSchema.nullable().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided',
  });
