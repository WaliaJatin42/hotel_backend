import { z } from 'zod';
import { isValidDate } from '../../common/validation.js';

const dateSchema = z.string().trim().refine(isValidDate, 'Date must be valid YYYY-MM-DD');

export const hotelIdParamSchema = z.strictObject({ hotelId: z.uuid() });
export const idParamSchema = z.strictObject({ hotelId: z.uuid(), id: z.uuid() });
export const roomIdParamSchema = z.strictObject({ hotelId: z.uuid(), roomId: z.uuid() });

export const boardQuerySchema = z.strictObject({
  date: dateSchema.optional(),
});

export const listTasksQuerySchema = z.strictObject({
  status: z.enum(['pending', 'assigned', 'in_progress', 'done', 'inspected', 'skipped']).optional(),
  assignedTo: z.uuid().optional(),
  date: dateSchema.optional(),
});

export const createTaskSchema = z.strictObject({
  room_id: z.uuid(),
  task_type: z.enum(['checkout_clean', 'stayover_clean', 'turndown', 'deep_clean', 'inspection', 'custom']),
  priority: z.enum(['low', 'normal', 'high', 'rush']).default('normal'),
  scheduled_for: dateSchema,
  assigned_to: z.uuid().nullable().optional(),
  workload_points: z.number().int().min(1).max(20).default(1),
  checklist: z.array(z.strictObject({ item: z.string().min(1), done: z.boolean().default(false) })).optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
});

export const updateTaskSchema = z
  .strictObject({
    status: z.enum(['pending', 'assigned', 'in_progress', 'done', 'inspected', 'skipped']).optional(),
    priority: z.enum(['low', 'normal', 'high', 'rush']).optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
    skip_reason: z.string().trim().max(500).nullable().optional(),
    checklist: z.array(z.strictObject({ item: z.string().min(1), done: z.boolean().default(false) })).optional(),
    workload_points: z.number().int().min(1).max(20).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: 'At least one field must be provided' });

export const assignTasksSchema = z
  .strictObject({
    task_ids: z.array(z.uuid()).min(1),
    assigned_to: z.uuid().optional(),
    attendant_ids: z.array(z.uuid()).min(1).optional(),
  })
  .refine((d) => Boolean(d.assigned_to) || Boolean(d.attendant_ids?.length), {
    message: 'Provide either assigned_to or attendant_ids',
  });

export const finishTaskSchema = z.strictObject({
  checklist: z.array(z.strictObject({ item: z.string().min(1), done: z.boolean() })).optional(),
  notes: z.string().trim().max(1000).optional(),
});

export const inspectTaskSchema = z
  .strictObject({
    result: z.enum(['pass', 'fail']),
    notes: z.string().trim().max(1000).optional(),
  })
  .refine((d) => d.result === 'pass' || Boolean(d.notes), {
    message: 'notes are required when inspection fails',
  });

export const updateRoomHkStateSchema = z
  .strictObject({
    dnd: z.boolean().optional(),
    service_requested: z.boolean().optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
    housekeeping_status: z.enum(['clean', 'dirty', 'inspected']).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: 'At least one field must be provided' });

export const createRoomBlockSchema = z
  .strictObject({
    room_id: z.uuid(),
    from_date: dateSchema,
    to_date: dateSchema,
    category: z.enum(['maintenance', 'renovation', 'deep_clean', 'other']),
    reason: z.string().trim().min(1).max(500),
    override_in_house: z.boolean().default(false),
  })
  .refine((d) => d.to_date >= d.from_date, { message: 'to_date must be on or after from_date' });

export const createLinenItemSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  par_level: z.number().int().min(0).default(0),
  is_active: z.boolean().default(true),
});

export const updateLinenItemSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(120).optional(),
    par_level: z.number().int().min(0).optional(),
    is_active: z.boolean().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: 'At least one field must be provided' });

const linenStateSchema = z.enum(['clean', 'in_use', 'laundry', 'discarded']);

export const createLinenMovementSchema = z
  .strictObject({
    linen_item_id: z.uuid(),
    from_state: linenStateSchema.nullable().optional(),
    to_state: linenStateSchema.nullable().optional(),
    quantity: z.number().int().positive(),
    room_id: z.uuid().nullable().optional(),
    note: z.string().trim().max(500).optional(),
  })
  .refine((d) => d.from_state != null || d.to_state != null, {
    message: 'At least one of from_state or to_state is required',
  })
  .refine((d) => d.to_state !== 'discarded' || Boolean(d.note), {
    message: 'note (reason) is required when discarding linen',
  });

export const createLostFoundSchema = z.strictObject({
  description: z.string().trim().min(1).max(1000),
  category: z.string().trim().max(80).nullable().optional(),
  found_location: z.string().trim().max(150).nullable().optional(),
  room_id: z.uuid().nullable().optional(),
  found_date: dateSchema,
  storage_location: z.string().trim().max(150).nullable().optional(),
  photo_keys: z.array(z.string().trim().min(1).max(500)).default([]),
  guest_id: z.uuid().nullable().optional(),
  stay_id: z.uuid().nullable().optional(),
  dispose_after: dateSchema.nullable().optional(),
});

export const updateLostFoundSchema = z
  .strictObject({
    status: z.enum(['found', 'matched', 'claimed', 'shipped', 'disposed']).optional(),
    storage_location: z.string().trim().max(150).nullable().optional(),
    guest_id: z.uuid().nullable().optional(),
    stay_id: z.uuid().nullable().optional(),
    claimed_by_name: z.string().trim().max(150).nullable().optional(),
    dispose_after: dateSchema.nullable().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: 'At least one field must be provided' });

export const minibarChargeSchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        description: z.string().trim().min(1).max(200),
        quantity: z.number().positive().default(1),
        unit_amount: z.number().positive(),
      })
    )
    .min(1),
});
