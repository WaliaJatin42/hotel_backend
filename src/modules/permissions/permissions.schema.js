import { z } from 'zod';

const keySchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9_]+$/, 'Key must contain only lowercase letters, digits, and underscores');

const actionSchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9_]+$/, 'Action must contain only lowercase letters, digits, and underscores');

export const idParamSchema = z.strictObject({
  id: z.uuid(),
});

export const createGroupSchema = z.strictObject({
  key: keySchema,
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(500).optional(),
  actions: z.array(actionSchema).min(1),
});

export const updateGroupSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(100).optional(),
    description: z.string().trim().max(500).nullable().optional(),
    addActions: z.array(actionSchema).optional(),
    removeActions: z.array(actionSchema).optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.description !== undefined ||
      data.addActions !== undefined ||
      data.removeActions !== undefined,
    { message: 'At least one field must be provided' }
  );
