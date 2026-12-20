import { z } from 'zod';
import { UUID_REGEX, isValidDate } from '../../common/validation.js';

const uuid = z.string().regex(UUID_REGEX, 'Invalid UUID');
const dateStr = z.string().refine(isValidDate, 'Invalid date');

// Domain 53
export const createTenantSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  slug: z.string().trim().regex(/^[a-z0-9-]+$/).max(80),
  region: z.string().trim().max(40).optional(),
});
export const createPlanSchema = z.strictObject({
  code: z.string().trim().min(1).max(60),
  name: z.string().trim().min(1).max(120),
  limits: z.record(z.string(), z.unknown()),
  priceMonthly: z.number().nonnegative().optional(),
});

// Domain 54
export const registerDeviceSchema = z.strictObject({
  deviceLabel: z.string().trim().max(120).optional(),
  platform: z.string().trim().max(40).optional(),
  pushToken: z.string().trim().max(500).optional(),
});
export const syncClientActionSchema = z.strictObject({
  clientActionId: uuid,
  result: z.record(z.string(), z.unknown()).optional(),
});

// Domain 55
export const upsertTranslationSchema = z.strictObject({
  entityType: z.string().trim().min(1).max(80),
  entityId: uuid,
  field: z.string().trim().min(1).max(80),
  language: z.string().trim().length(2).toLowerCase(),
  text: z.string().min(1),
});
export const upsertCurrencySchema = z.strictObject({
  code: z.string().trim().length(3).toUpperCase(),
  name: z.string().trim().min(1).max(80),
  symbol: z.string().trim().max(10).optional(),
  decimalPlaces: z.number().int().min(0).max(4).default(2),
});

// Domain 56
export const createFileMetadataSchema = z.strictObject({
  hotelId: uuid.nullable().optional(),
  ownerType: z.string().trim().min(1).max(80),
  ownerId: z.string().trim().min(1).max(120),
  originalName: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(1).max(120),
  sizeBytes: z.number().int().positive(),
  sha256: z.string().trim().max(64).optional(),
  classification: z.enum(['public', 'internal', 'confidential']).default('internal'),
  retentionUntil: dateStr.optional(),
});

// Domain 57
export const upsertSearchDocSchema = z.strictObject({
  entityType: z.string().trim().min(1).max(60),
  entityId: uuid,
  hotelId: uuid.nullable().optional(),
  title: z.string().trim().min(1).max(240),
  subtitle: z.string().trim().max(240).optional(),
  keywords: z.string().trim().max(500).optional(),
  requiredPermission: z.string().trim().min(1).max(100),
  boost: z.number().int().min(-100).max(100).default(0),
});

// Domain 60
export const createApiClientSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  scopes: z.array(z.string().trim().min(1)).min(1),
  hotelIds: z.array(uuid).default([]),
  rateLimitPerMin: z.number().int().positive().max(10_000).default(120),
  environment: z.enum(['sandbox', 'production']).default('sandbox'),
});

// Domain 61
export const createAiAuditLogSchema = z.strictObject({
  feature: z.string().trim().min(1).max(120),
  hotelId: uuid.nullable().optional(),
  model: z.string().trim().min(1).max(120),
  inputHash: z.string().trim().max(128).optional(),
  outputRef: z.string().trim().max(240).optional(),
  tokensIn: z.number().int().nonnegative().optional(),
  tokensOut: z.number().int().nonnegative().optional(),
});

// Domain 62
export const createAccessReviewSchema = z.strictObject({
  period: z.string().trim().min(1).max(40),
  hotelId: uuid.nullable().optional(),
});
export const decideAccessReviewItemSchema = z.strictObject({
  decision: z.enum(['keep', 'remove', 'reduce']),
});
export const createSubprocessorSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  purpose: z.string().trim().min(1).max(400),
  dataCategories: z.array(z.string().trim().max(80)).default([]),
  region: z.string().trim().max(80).optional(),
  contractFileKey: z.string().trim().max(300).optional(),
  reviewedOn: dateStr.optional(),
});
