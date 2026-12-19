import { z } from 'zod';
import { isValidDate } from '../../common/validation.js';

const dateSchema = z.string().trim().refine(isValidDate, 'Date must be valid YYYY-MM-DD');
const iso2Schema = z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/);
const langSchema = z.string().trim().toLowerCase().regex(/^[a-z]{2}$/);

export const idParamSchema = z.strictObject({ id: z.uuid() });
export const docParamSchema = z.strictObject({ id: z.uuid(), docId: z.uuid() });

export const searchGuestsQuerySchema = z.strictObject({
  q: z.string().trim().max(150).optional(),
  email: z.string().trim().max(150).optional(),
  phone: z.string().trim().max(40).optional(),
  hotelId: z.uuid().optional(),
  tag: z.string().trim().max(50).optional(),
  cursor: z.string().trim().min(1).optional(),
});

export const createGuestSchema = z.strictObject({
  title: z.string().trim().max(20).nullable().optional(),
  first_name: z.string().trim().min(1).max(100),
  last_name: z.string().trim().max(100).nullable().optional(),
  email: z.string().trim().toLowerCase().pipe(z.email()).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  default_country: iso2Schema.default('IN'),
  date_of_birth: dateSchema.nullable().optional(),
  gender: z.string().trim().max(30).nullable().optional(),
  nationality: iso2Schema.nullable().optional(),
  language: langSchema.nullable().optional(),
  address_line1: z.string().trim().max(200).nullable().optional(),
  address_line2: z.string().trim().max(200).nullable().optional(),
  city: z.string().trim().max(100).nullable().optional(),
  state: z.string().trim().max(100).nullable().optional(),
  country_code: iso2Schema.nullable().optional(),
  postal_code: z.string().trim().max(20).nullable().optional(),
  company_id: z.uuid().nullable().optional(),
  vip_level: z.number().int().min(0).max(5).default(0),
  tags: z.array(z.string().trim().min(1).max(50)).default([]),
  preferences: z.record(z.string(), z.unknown()).default({}),
  hotel_id: z.uuid().nullable().optional(),
});

export const updateGuestSchema = z
  .strictObject({
    title: z.string().trim().max(20).nullable().optional(),
    first_name: z.string().trim().min(1).max(100).optional(),
    last_name: z.string().trim().max(100).nullable().optional(),
    email: z.string().trim().toLowerCase().pipe(z.email()).nullable().optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    default_country: iso2Schema.optional(),
    date_of_birth: dateSchema.nullable().optional(),
    gender: z.string().trim().max(30).nullable().optional(),
    nationality: iso2Schema.nullable().optional(),
    language: langSchema.nullable().optional(),
    address_line1: z.string().trim().max(200).nullable().optional(),
    address_line2: z.string().trim().max(200).nullable().optional(),
    city: z.string().trim().max(100).nullable().optional(),
    state: z.string().trim().max(100).nullable().optional(),
    country_code: iso2Schema.nullable().optional(),
    postal_code: z.string().trim().max(20).nullable().optional(),
    company_id: z.uuid().nullable().optional(),
    vip_level: z.number().int().min(0).max(5).optional(),
    tags: z.array(z.string().trim().min(1).max(50)).optional(),
    preferences: z.record(z.string(), z.unknown()).optional(),
    is_blacklisted: z.boolean().optional(),
    blacklist_reason: z.string().trim().max(500).nullable().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: 'At least one field must be provided' });

export const deleteGuestQuerySchema = z.strictObject({
  anonymize: z.enum(['true', 'false']).optional(),
  confirm: z.enum(['true', 'false']).optional(),
});

export const mergeGuestsSchema = z.strictObject({
  duplicate_ids: z.array(z.uuid()).min(1).max(20),
});

export const createNoteSchema = z.strictObject({
  hotel_id: z.uuid().nullable().optional(),
  note: z.string().trim().min(1).max(2000),
  is_alert: z.boolean().default(false),
});

export const putConsentsSchema = z.strictObject({
  consents: z
    .array(
      z.strictObject({
        consent_type: z.enum([
          'data_processing',
          'marketing_email',
          'marketing_sms',
          'marketing_whatsapp',
        ]),
        granted: z.boolean(),
        source: z.string().trim().max(100).optional(),
      })
    )
    .min(1),
});

export const createDocumentSchema = z.strictObject({
  doc_type: z.enum(['passport', 'national_id', 'driving_license', 'visa', 'other']),
  number: z.string().trim().min(3).max(60),
  issuing_country: iso2Schema.nullable().optional(),
  expiry_date: dateSchema.nullable().optional(),
  departure_date: dateSchema.optional(),
  content_type: z.enum(['image/jpeg', 'image/png', 'application/pdf']).optional(),
});
