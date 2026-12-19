import crypto from 'node:crypto';
import { AppError } from '../../common/errors.js';

const BASE32_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const ALLOWED_TRANSITIONS = new Map([
  ['pending', new Set(['confirmed', 'cancelled'])],
  ['confirmed', new Set(['checked_in', 'cancelled', 'no_show'])],
  ['checked_in', new Set(['checked_out'])],
  ['checked_out', new Set()],
  ['cancelled', new Set()],
  ['no_show', new Set()],
]);

export function generateConfirmationNo(hotelCode = 'HTL') {
  const bytes = crypto.randomBytes(8);
  let suffix = '';
  for (let i = 0; i < 8; i += 1) {
    suffix += BASE32_ALPHABET[bytes[i] % BASE32_ALPHABET.length];
  }
  return `${hotelCode.toUpperCase()}-${suffix}`;
}

export function assertValidTransition(fromStatus, toStatus) {
  if (fromStatus === toStatus) return;
  const allowed = ALLOWED_TRANSITIONS.get(fromStatus);
  if (!allowed || !allowed.has(toStatus)) {
    throw new AppError(409, `Invalid reservation status transition from '${fromStatus}' to '${toStatus}'`);
  }
}

export function maskEmail(email) {
  if (!email) return null;
  const [local, domain] = email.split('@');
  if (!domain) return '***';
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}***@${domain}`;
}

export function maskPhone(phone) {
  if (!phone) return null;
  const cleaned = String(phone);
  if (cleaned.length <= 4) return '****';
  return `${'*'.repeat(cleaned.length - 4)}${cleaned.slice(-4)}`;
}
