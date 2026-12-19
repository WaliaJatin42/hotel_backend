import { z } from 'zod';

export const guestIdParamSchema = z.strictObject({ id: z.uuid() });

export const replaceTiersSchema = z.strictObject({
  tiers: z
    .array(
      z.strictObject({
        name: z.string().trim().min(1).max(60),
        min_points: z.number().int().min(0),
        earn_multiplier: z.number().positive().max(20).default(1),
        benefits: z.record(z.string(), z.unknown()).default({}),
        sort_order: z.number().int().min(0).default(0),
      })
    )
    .min(1),
});

export const redeemPointsSchema = z.strictObject({
  points: z.number().int().positive(),
  hotel_id: z.uuid().nullable().optional(),
  reference_type: z.string().trim().max(40).optional(),
  reference_id: z.string().trim().max(100).optional(),
  note: z.string().trim().max(500).optional(),
});

export const adjustPointsSchema = z.strictObject({
  points: z.number().int().refine((v) => v !== 0, 'points must be non-zero'),
  reason: z.string().trim().min(1).max(500),
  hotel_id: z.uuid().nullable().optional(),
});
