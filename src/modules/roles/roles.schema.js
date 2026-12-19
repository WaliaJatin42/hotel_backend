import { z } from 'zod';

export const idParamSchema = z.strictObject({
  id: z.uuid(),
});

export const createRoleSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(500).optional(),
  permissions: z.array(z.string().trim().min(1)).default([]),
});

export const updateRoleSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(100).optional(),
    description: z.string().trim().max(500).nullable().optional(),
    permissions: z.array(z.string().trim().min(1)).optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.description !== undefined ||
      data.permissions !== undefined,
    { message: 'At least one field must be provided' }
  );

export const replacePermissionsSchema = z.strictObject({
  permissions: z.array(z.string().trim().min(1)),
});
