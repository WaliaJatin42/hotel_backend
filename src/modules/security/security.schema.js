import { z } from 'zod';

const uuid = z.string().uuid();
const strongPassword = z.string().min(8).max(128);

export const idParamSchema = z.strictObject({ id: uuid });

export const forgotPasswordSchema = z.strictObject({
  email: z.string().trim().email().max(255),
});

export const resetPasswordSchema = z.strictObject({
  token: z.string().trim().min(10).max(500),
  new_password: strongPassword,
});

export const acceptInviteSchema = z.strictObject({
  token: z.string().trim().min(10).max(500),
  password: strongPassword,
});

export const mfaVerifySchema = z.strictObject({
  mfa_token: z.string().trim().min(10).max(2000),
  code: z.string().trim().min(6).max(32),
});

export const mfaCodeSchema = z.strictObject({
  code: z.string().trim().min(6).max(32),
});

export const changePasswordSchema = z.strictObject({
  current_password: z.string().min(1).max(128),
  new_password: strongPassword,
});

export const loginEventsQuerySchema = z.strictObject({
  userId: uuid.optional(),
  ip: z.string().trim().max(64).optional(),
});
