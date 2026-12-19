import { z } from 'zod';

export const hotelIdParamSchema = z.strictObject({ hotelId: z.uuid() });
export const idParamSchema = z.strictObject({ hotelId: z.uuid(), id: z.uuid() });

export const listFeedbackQuerySchema = z.strictObject({
  status: z.enum(['new', 'acknowledged', 'resolved']).optional(),
  is_complaint: z.enum(['true', 'false']).optional(),
});

export const createFeedbackSchema = z.strictObject({
  guest_id: z.uuid().nullable().optional(),
  reservation_id: z.uuid().nullable().optional(),
  source: z.enum(['survey', 'email', 'in_person', 'ota', 'other']).default('survey'),
  overall_rating: z.number().int().min(1).max(5).nullable().optional(),
  category_ratings: z.record(z.string(), z.number().int().min(1).max(5)).nullable().optional(),
  comment: z.string().trim().max(2000).nullable().optional(),
  is_complaint: z.boolean().default(false),
});

export const updateFeedbackSchema = z
  .strictObject({
    status: z.enum(['new', 'acknowledged', 'resolved']).optional(),
    response: z.string().trim().max(2000).nullable().optional(),
    is_complaint: z.boolean().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: 'At least one field must be provided' });
