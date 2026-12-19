import { z } from 'zod';

const uuid = z.string().uuid();
const channelEnum = z.enum(['email', 'sms', 'whatsapp', 'push', 'in_app']);
const categoryEnum = z.enum(['transactional', 'marketing', 'alert']);
const audienceEnum = z.enum(['guest', 'staff_role', 'staff_user']);

export const idParamSchema = z.strictObject({ id: uuid });
export const hotelIdParamSchema = z.strictObject({ hotelId: uuid });
export const hotelItemParamSchema = z.strictObject({ hotelId: uuid, id: uuid });
export const providerParamSchema = z.strictObject({ provider: z.string().trim().min(1).max(60) });
export const unsubParamSchema = z.strictObject({ token: z.string().trim().min(10).max(1000) });

export const listTemplatesQuerySchema = z.strictObject({
  hotelId: uuid.optional(),
  eventKey: z.string().trim().max(100).optional(),
  channel: channelEnum.optional(),
});

export const createTemplateSchema = z.strictObject({
  hotel_id: uuid.nullable().optional(),
  event_key: z.string().trim().min(1).max(100),
  channel: channelEnum,
  language: z.string().trim().length(2).transform((s) => s.toLowerCase()).default('en'),
  subject: z.string().trim().max(300).nullable().optional(),
  body: z.string().min(1).max(10000),
  provider_template_id: z.string().trim().max(150).nullable().optional(),
  variables: z.array(z.string().trim().min(1).max(80)).max(50).nullable().optional(),
  is_active: z.boolean().default(true),
});

export const updateTemplateSchema = z.strictObject({
  subject: z.string().trim().max(300).nullable().optional(),
  body: z.string().min(1).max(10000).optional(),
  provider_template_id: z.string().trim().max(150).nullable().optional(),
  variables: z.array(z.string().trim().min(1).max(80)).max(50).nullable().optional(),
  is_active: z.boolean().optional(),
}).refine((v) => Object.keys(v).length > 0, {
  message: 'At least one field must be provided',
});

export const previewTemplateSchema = z.strictObject({
  variables: z.record(z.string(), z.unknown()).default({}),
});

export const testTemplateSchema = z.strictObject({
  to_address: z.string().trim().min(1).max(255),
  variables: z.record(z.string(), z.unknown()).default({}),
});

export const listRulesQuerySchema = z.strictObject({
  hotelId: uuid.optional(),
  eventKey: z.string().trim().max(100).optional(),
});

export const upsertRuleSchema = z.strictObject({
  id: uuid.optional(),
  hotel_id: uuid.nullable().optional(),
  event_key: z.string().trim().min(1).max(100),
  channel: channelEnum,
  audience: audienceEnum,
  audience_ref: z.string().trim().max(150).nullable().optional(),
  category: categoryEnum.default('transactional'),
  delay_minutes: z.number().int().min(0).max(43200).default(0),
  send_window: z.strictObject({
    from: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    to: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  }).nullable().optional(),
  is_enabled: z.boolean().default(true),
});

export const listNotificationsQuerySchema = z.strictObject({
  status: z.enum(['queued', 'sending', 'sent', 'delivered', 'failed', 'skipped']).optional(),
  event: z.string().trim().max(100).optional(),
});

export const upsertProviderSchema = z.strictObject({
  hotel_id: uuid.nullable().optional(),
  channel: channelEnum,
  provider: z.string().trim().min(1).max(60),
  config: z.record(z.string(), z.unknown()).default({}),
  from_name: z.string().trim().max(150).nullable().optional(),
  from_address: z.string().trim().max(255).nullable().optional(),
  is_active: z.boolean().default(true),
});

export const registerDeviceSchema = z.strictObject({
  platform: z.enum(['ios', 'android', 'web']),
  token: z.string().trim().min(10).max(500),
});

export const webhookBodySchema = z.strictObject({
  provider_ref: z.string().trim().min(1).max(200),
  event: z.enum(['delivered', 'failed', 'bounce', 'complaint']),
  error: z.string().trim().max(500).optional(),
});
