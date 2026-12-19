import { z } from 'zod';

const keySchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9_]+$/, 'Key must contain only lowercase letters, digits, and underscores');

export const amenityIdParamSchema = z.strictObject({
  id: z.uuid(),
});

export const listAmenitiesQuerySchema = z.strictObject({
  category: z.enum(['hotel', 'room']).optional(),
});

export const createAmenitySchema = z.strictObject({
  key: keySchema,
  name: z.string().trim().min(1).max(100),
  category: z.enum(['hotel', 'room']),
  icon: z.string().trim().max(100).nullable().optional(),
});

export const updateAmenitySchema = z
  .strictObject({
    name: z.string().trim().min(1).max(100).optional(),
    category: z.enum(['hotel', 'room']).optional(),
    icon: z.string().trim().max(100).nullable().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided',
  });

export const replaceAmenitiesSchema = z.strictObject({
  amenityIds: z.array(z.uuid()),
});
