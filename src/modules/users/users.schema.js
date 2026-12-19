import { z } from 'zod';

export const idParamSchema = z.strictObject({
  id: z.uuid(),
});

export const listUsersQuerySchema = z.strictObject({
  cursor: z.string().trim().min(1).optional(),
  search: z.string().trim().max(200).optional(),
});

export const createUserSchema = z.strictObject({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  password: z.string().min(8).max(128),
  name: z.string().trim().min(1).max(100),
  isActive: z.boolean().optional(),
});

export const updateUserSchema = z
  .strictObject({
    email: z.string().trim().toLowerCase().pipe(z.email()).optional(),
    password: z.string().min(8).max(128).optional(),
    name: z.string().trim().min(1).max(100).optional(),
    isActive: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.email !== undefined ||
      data.password !== undefined ||
      data.name !== undefined ||
      data.isActive !== undefined,
    { message: 'At least one field must be provided' }
  );

export const assignRolesSchema = z.strictObject({
  assignments: z.array(
    z.strictObject({
      roleId: z.uuid(),
      hotelId: z.uuid().nullable().optional(),
    })
  ),
});
