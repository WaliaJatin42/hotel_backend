import { z } from 'zod';

export const hotelIdParamSchema = z.strictObject({
  hotelId: z.uuid(),
});

export const roomTypeIdParamSchema = z.strictObject({
  hotelId: z.uuid(),
  id: z.uuid(),
});

export const createRoomTypeSchema = z
  .strictObject({
    code: z.string().trim().min(1).max(30),
    name: z.string().trim().min(1).max(100),
    description: z.string().trim().max(2000).nullable().optional(),
    base_occupancy: z.number().int().min(1).max(20).default(2),
    max_adults: z.number().int().min(1).max(20).default(2),
    max_children: z.number().int().min(0).max(20).default(0),
    max_occupancy: z.number().int().min(1).max(30).default(2),
    bed_config: z.string().trim().max(100).nullable().optional(),
    size_sqm: z.number().positive().max(10000).nullable().optional(),
    smoking_allowed: z.boolean().default(false),
    sort_order: z.number().int().min(0).default(0),
    is_active: z.boolean().default(true),
  })
  .refine((data) => data.max_occupancy >= data.base_occupancy, {
    message: 'max_occupancy must be at least base_occupancy',
  })
  .refine((data) => data.max_adults + data.max_children >= data.max_occupancy, {
    message: 'max_adults + max_children must be at least max_occupancy',
  });

export const updateRoomTypeSchema = z
  .strictObject({
    code: z.string().trim().min(1).max(30).optional(),
    name: z.string().trim().min(1).max(100).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    base_occupancy: z.number().int().min(1).max(20).optional(),
    max_adults: z.number().int().min(1).max(20).optional(),
    max_children: z.number().int().min(0).max(20).optional(),
    max_occupancy: z.number().int().min(1).max(30).optional(),
    bed_config: z.string().trim().max(100).nullable().optional(),
    size_sqm: z.number().positive().max(10000).nullable().optional(),
    smoking_allowed: z.boolean().optional(),
    sort_order: z.number().int().min(0).optional(),
    is_active: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided',
  });
