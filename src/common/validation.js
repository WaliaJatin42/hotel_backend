import { AppError } from './errors.js';

export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIME_REGEX = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;
const DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_CURRENCIES = new Set(Intl.supportedValuesOf('currency'));

export function parseOrThrow(schema, value) {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const message = parsed.error.issues.map((issue) => issue.message).join(', ');
    throw new AppError(400, message);
  }
  return parsed.data;
}

export function isValidTimeZone(value) {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function isValidCurrencyCode(value) {
  return ISO_CURRENCIES.has(value);
}

export function isValidTime(value) {
  return TIME_REGEX.test(value);
}

export function isValidDate(value) {
  const match = DATE_REGEX.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export function encodeCursor(sortValue, id) {
  return Buffer.from(JSON.stringify({ v: sortValue, id })).toString('base64url');
}

export function decodeCursor(cursor) {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      !parsed ||
      parsed.v === undefined ||
      parsed.v === null ||
      typeof parsed.id !== 'string' ||
      !UUID_REGEX.test(parsed.id)
    ) {
      throw new Error('Invalid cursor');
    }
    return { v: parsed.v, id: parsed.id };
  } catch {
    throw new AppError(400, 'Invalid cursor');
  }
}

export function escapeLike(value) {
  return value.replace(/[%_\\]/g, '\\$&');
}
