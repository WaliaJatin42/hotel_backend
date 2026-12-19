import { z } from 'zod';

export const hotelIdParamSchema = z.strictObject({
  hotelId: z.uuid(),
});

export const entityIdParamSchema = z.strictObject({
  hotelId: z.uuid(),
  id: z.uuid(),
});

export const createBuildingSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9_-]{1,20}$/, 'Building code must be 1 to 20 uppercase letters, digits, _ or -'),
});

export const updateBuildingSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(100).optional(),
    code: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9_-]{1,20}$/, 'Building code must be 1 to 20 uppercase letters, digits, _ or -')
      .optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided',
  });

export const createFloorSchema = z.strictObject({
  building_id: z.uuid().nullable().optional(),
  floor_number: z.number().int().min(-20).max(200),
  name: z.string().trim().max(100).nullable().optional(),
});

export const updateFloorSchema = z
  .strictObject({
    building_id: z.uuid().nullable().optional(),
    floor_number: z.number().int().min(-20).max(200).optional(),
    name: z.string().trim().max(100).nullable().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided',
  });

export const deleteFloorQuerySchema = z.strictObject({
  confirm: z.enum(['true', 'false']).optional(),
});
