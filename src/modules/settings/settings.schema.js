import { z } from 'zod';

const uuid = z.string().uuid();

export const hotelIdParamSchema = z.strictObject({ hotelId: uuid });
export const hotelKeyParamSchema = z.strictObject({ hotelId: uuid, key: z.string().trim().min(1).max(120) });

export const putSettingSchema = z.strictObject({
  key: z.string().trim().min(1).max(120),
  value: z.unknown(),
  expected_version: z.number().int().min(1).optional(),
  reason: z.string().trim().max(300).optional(),
});

export const historyQuerySchema = z.strictObject({
  key: z.string().trim().max(120).optional(),
});

export const putNumberingSchema = z.strictObject({
  doc_type: z.string().trim().min(1).max(20).transform((s) => s.toUpperCase()),
  pattern: z.string().trim().min(1).max(80).default('{PREFIX}-{YYYY}-{N:6}'),
  prefix: z.string().trim().min(1).max(20).transform((s) => s.toUpperCase()),
  reset_period: z.enum(['never', 'year', 'month', 'day']).default('year'),
});

export const putFeatureFlagSchema = z.strictObject({
  key: z.string().trim().refine((k) => k.startsWith('feature.'), { message: 'Feature flag key must start with feature.' }),
  hotel_id: uuid.nullable().optional(),
  enabled: z.boolean(),
  reason: z.string().trim().max(300).optional(),
});
