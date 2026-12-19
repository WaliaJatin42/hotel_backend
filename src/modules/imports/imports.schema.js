import { z } from 'zod';

const uuid = z.string().uuid();

export const idParamSchema = z.strictObject({ id: uuid });
export const entityTypeParamSchema = z.strictObject({
  entityType: z.enum(['room_types', 'rooms', 'guests', 'stock_items', 'reservations']),
});

export const createImportSchema = z.strictObject({
  hotel_id: uuid.nullable().optional(),
  entity_type: z.enum(['room_types', 'rooms', 'guests', 'stock_items', 'reservations']),
  external_system: z.string().trim().min(1).max(60).default('legacy'),
  source_file_key: z.string().trim().min(1).max(300).default('inline'),
  mapping: z.record(z.string(), z.string()).default({}),
  rows: z.array(z.record(z.string(), z.unknown())).min(1).max(500),
});
