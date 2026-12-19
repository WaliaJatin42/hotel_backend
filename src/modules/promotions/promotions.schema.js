import { z } from 'zod';
import { isValidDate } from '../../common/validation.js';

const dateSchema = z.string().trim().refine(isValidDate, 'Date must be valid YYYY-MM-DD');

export const hotelIdParamSchema = z.strictObject({ hotelId: z.uuid() });
export const idParamSchema = z.strictObject({ hotelId: z.uuid(), id: z.uuid() });

const scopeSchema = z.strictObject({
  rate_plan_id: z.uuid().nullable().optional(),
  room_type_id: z.uuid().nullable().optional(),
});

export const createPromotionSchema = z
  .strictObject({
    code: z.string().trim().toUpperCase().min(1).max(40).nullable().optional(),
    name: z.string().trim().min(1).max(120),
    discount_type: z.enum(['percent', 'fixed']),
    discount_value: z.number().positive(),
    booking_from: dateSchema.nullable().optional(),
    booking_to: dateSchema.nullable().optional(),
    stay_from: dateSchema.nullable().optional(),
    stay_to: dateSchema.nullable().optional(),
    min_nights: z.number().int().min(1).max(365).default(1),
    usage_limit: z.number().int().min(1).nullable().optional(),
    is_stackable: z.boolean().default(false),
    is_active: z.boolean().default(true),
    scopes: z.array(scopeSchema).default([]),
  })
  .refine((d) => d.discount_type !== 'percent' || d.discount_value <= 100, {
    message: 'Percent discount cannot exceed 100',
  });

export const updatePromotionSchema = z
  .strictObject({
    code: z.string().trim().toUpperCase().min(1).max(40).nullable().optional(),
    name: z.string().trim().min(1).max(120).optional(),
    discount_type: z.enum(['percent', 'fixed']).optional(),
    discount_value: z.number().positive().optional(),
    booking_from: dateSchema.nullable().optional(),
    booking_to: dateSchema.nullable().optional(),
    stay_from: dateSchema.nullable().optional(),
    stay_to: dateSchema.nullable().optional(),
    min_nights: z.number().int().min(1).max(365).optional(),
    usage_limit: z.number().int().min(1).nullable().optional(),
    is_stackable: z.boolean().optional(),
    is_active: z.boolean().optional(),
    scopes: z.array(scopeSchema).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: 'At least one field must be provided' });

export const createPackageSchema = z.strictObject({
  code: z.string().trim().toUpperCase().min(1).max(30),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1000).nullable().optional(),
  price: z.number().min(0).default(0),
  pricing_mode: z.enum(['per_stay', 'per_night', 'per_person_per_night']).default('per_stay'),
  is_active: z.boolean().default(true),
  rate_plan_links: z
    .array(
      z.strictObject({
        rate_plan_id: z.uuid(),
        is_included: z.boolean().default(false),
      })
    )
    .default([]),
});

export const updatePackageSchema = z
  .strictObject({
    code: z.string().trim().toUpperCase().min(1).max(30).optional(),
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(1000).nullable().optional(),
    price: z.number().min(0).optional(),
    pricing_mode: z.enum(['per_stay', 'per_night', 'per_person_per_night']).optional(),
    is_active: z.boolean().optional(),
    rate_plan_links: z
      .array(
        z.strictObject({
          rate_plan_id: z.uuid(),
          is_included: z.boolean().default(false),
        })
      )
      .optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: 'At least one field must be provided' });
