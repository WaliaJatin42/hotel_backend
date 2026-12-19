import { z } from 'zod';
import {
  isValidCurrencyCode,
  isValidTime,
  isValidTimeZone,
} from '../../common/validation.js';

const hotelCodeSchema = z
  .string()
  .trim()
  .regex(/^[A-Z0-9]{2,10}$/, 'Hotel code must be 2 to 10 uppercase letters or digits');

const timezoneSchema = z
  .string()
  .trim()
  .refine(isValidTimeZone, 'Invalid IANA time zone');

const currencySchema = z
  .string()
  .trim()
  .toUpperCase()
  .refine(isValidCurrencyCode, 'Invalid ISO 4217 currency code');

const timeSchema = z
  .string()
  .trim()
  .refine(isValidTime, 'Time must be in HH:MM or HH:MM:SS format');

const countryCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{2}$/, 'Country code must be 2 uppercase letters');

const statusSchema = z.enum(['draft', 'active', 'inactive']);

export const hotelIdParamSchema = z.strictObject({
  hotelId: z.uuid(),
});

export const listHotelsQuerySchema = z.strictObject({
  cursor: z.string().trim().min(1).optional(),
  search: z.string().trim().max(200).optional(),
  status: statusSchema.optional(),
});

export const deleteHotelQuerySchema = z.strictObject({
  force: z.enum(['true', 'false']).optional(),
});

export const createHotelSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  code: hotelCodeSchema,
  legal_name: z.string().trim().max(200).nullable().optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  star_rating: z.number().int().min(1).max(5).nullable().optional(),
  address_line1: z.string().trim().max(200).nullable().optional(),
  address_line2: z.string().trim().max(200).nullable().optional(),
  city: z.string().trim().max(100).nullable().optional(),
  state: z.string().trim().max(100).nullable().optional(),
  country_code: countryCodeSchema.nullable().optional(),
  postal_code: z.string().trim().max(20).nullable().optional(),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  email: z.string().trim().toLowerCase().pipe(z.email()).nullable().optional(),
  website: z.string().trim().url().max(300).nullable().optional(),
  tax_registration_no: z.string().trim().max(100).nullable().optional(),
  timezone: timezoneSchema.default('Asia/Kolkata'),
  currency_code: currencySchema.default('INR'),
  check_in_time: timeSchema.default('14:00'),
  check_out_time: timeSchema.default('11:00'),
  status: statusSchema.default('active'),
});

// code is intentionally excluded so it cannot be changed after creation.
export const updateHotelSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(200).optional(),
    legal_name: z.string().trim().max(200).nullable().optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    star_rating: z.number().int().min(1).max(5).nullable().optional(),
    address_line1: z.string().trim().max(200).nullable().optional(),
    address_line2: z.string().trim().max(200).nullable().optional(),
    city: z.string().trim().max(100).nullable().optional(),
    state: z.string().trim().max(100).nullable().optional(),
    country_code: countryCodeSchema.nullable().optional(),
    postal_code: z.string().trim().max(20).nullable().optional(),
    latitude: z.number().min(-90).max(90).nullable().optional(),
    longitude: z.number().min(-180).max(180).nullable().optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    email: z.string().trim().toLowerCase().pipe(z.email()).nullable().optional(),
    website: z.string().trim().url().max(300).nullable().optional(),
    tax_registration_no: z.string().trim().max(100).nullable().optional(),
    timezone: timezoneSchema.optional(),
    currency_code: currencySchema.optional(),
    check_in_time: timeSchema.optional(),
    check_out_time: timeSchema.optional(),
    status: statusSchema.optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided',
  });

export const createImageSchema = z.strictObject({
  room_type_id: z.uuid().nullable().optional(),
  url: z.string().trim().url().max(1000),
  caption: z.string().trim().max(300).nullable().optional(),
  sort_order: z.number().int().min(0).default(0),
});

export const listImagesQuerySchema = z.strictObject({
  room_type_id: z.uuid().optional(),
});

export const imageIdParamSchema = z.strictObject({
  hotelId: z.uuid(),
  imageId: z.uuid(),
});
