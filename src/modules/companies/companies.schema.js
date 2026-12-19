import { z } from 'zod';

const countrySchema = z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/);

export const idParamSchema = z.strictObject({ id: z.uuid() });

export const listCompaniesQuerySchema = z.strictObject({
  search: z.string().trim().max(150).optional(),
});

export const createCompanySchema = z.strictObject({
  name: z.string().trim().min(1).max(150),
  tax_registration_no: z.string().trim().max(100).nullable().optional(),
  contact_name: z.string().trim().max(150).nullable().optional(),
  contact_email: z.string().trim().toLowerCase().pipe(z.email()).nullable().optional(),
  contact_phone: z.string().trim().max(40).nullable().optional(),
  address: z.string().trim().max(500).nullable().optional(),
  country_code: countrySchema.nullable().optional(),
  credit_days: z.number().int().min(0).max(365).default(0),
  credit_limit: z.number().min(0).nullable().optional(),
  default_rate_plan_id: z.uuid().nullable().optional(),
  is_active: z.boolean().default(true),
  notes: z.string().trim().max(1000).nullable().optional(),
});

export const updateCompanySchema = z
  .strictObject({
    name: z.string().trim().min(1).max(150).optional(),
    tax_registration_no: z.string().trim().max(100).nullable().optional(),
    contact_name: z.string().trim().max(150).nullable().optional(),
    contact_email: z.string().trim().toLowerCase().pipe(z.email()).nullable().optional(),
    contact_phone: z.string().trim().max(40).nullable().optional(),
    address: z.string().trim().max(500).nullable().optional(),
    country_code: countrySchema.nullable().optional(),
    credit_days: z.number().int().min(0).max(365).optional(),
    credit_limit: z.number().min(0).nullable().optional(),
    default_rate_plan_id: z.uuid().nullable().optional(),
    is_active: z.boolean().optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: 'At least one field must be provided' });
