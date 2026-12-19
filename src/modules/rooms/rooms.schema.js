import { z } from 'zod';

const roomStatusSchema = z.enum(['active', 'out_of_service', 'retired']);

export const hotelIdParamSchema = z.strictObject({
  hotelId: z.uuid(),
});

export const roomIdParamSchema = z.strictObject({
  hotelId: z.uuid(),
  id: z.uuid(),
});

export const listRoomsQuerySchema = z.strictObject({
  cursor: z.string().trim().min(1).optional(),
  room_type_id: z.uuid().optional(),
  floor_id: z.uuid().optional(),
  status: roomStatusSchema.optional(),
});

export const createRoomSchema = z.strictObject({
  room_type_id: z.uuid(),
  floor_id: z.uuid().nullable().optional(),
  room_number: z.string().trim().min(1).max(20),
  status: roomStatusSchema.default('active'),
  notes: z.string().trim().max(1000).nullable().optional(),
});

export const updateRoomSchema = z
  .strictObject({
    room_type_id: z.uuid().optional(),
    floor_id: z.uuid().nullable().optional(),
    room_number: z.string().trim().min(1).max(20).optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided',
  });

export const updateRoomStatusSchema = z.strictObject({
  status: roomStatusSchema,
  notes: z.string().trim().max(1000).nullable().optional(),
});

export const bulkCreateRoomsSchema = z
  .strictObject({
    room_type_id: z.uuid(),
    floor_id: z.uuid().nullable().optional(),
    prefix: z.string().trim().max(10).default(''),
    start_number: z.number().int().min(0).max(999999),
    end_number: z.number().int().min(0).max(999999),
    status: roomStatusSchema.default('active'),
  })
  .refine((data) => data.end_number >= data.start_number, {
    message: 'end_number must be greater than or equal to start_number',
  })
  .refine((data) => data.end_number - data.start_number + 1 <= 500, {
    message: 'Bulk room creation is capped at 500 rooms per request',
  });
