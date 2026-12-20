import { AppError } from './errors.js';
import { UUID_REGEX } from './validation.js';

export function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

export function assertUuid(value, label = 'id') {
  if (typeof value !== 'string' || !UUID_REGEX.test(value)) {
    throw new AppError(400, `Invalid ${label}`);
  }
  return value;
}

export function mapPgError(err, context = 'record') {
  if (err?.code === '23505') return new AppError(409, `Duplicate ${context}`);
  if (err?.code === '23P01') return new AppError(409, `Conflicting schedule or range for ${context}`);
  if (err?.code === '23503') return new AppError(400, `Referenced record does not exist for ${context}`);
  if (err?.code === '23514') return new AppError(400, `Constraint violation for ${context}`);
  if (err?.code === '22P02') return new AppError(400, `Invalid input format for ${context}`);
  return err;
}

export function buildInsert(table, data, returning = '*') {
  const keys = Object.keys(data).filter((k) => data[k] !== undefined);
  const cols = keys.map((k) => `"${k}"`).join(', ');
  const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
  const values = keys.map((k) => data[k]);
  return {
    text: `INSERT INTO ${table} (${cols}) VALUES (${placeholders}) RETURNING ${returning}`,
    values,
  };
}

export function buildUpdate(table, data, whereCols, whereVals, returning = '*') {
  const keys = Object.keys(data).filter((k) => data[k] !== undefined);
  if (keys.length === 0) return null;
  const sets = keys.map((k, i) => `"${k}" = $${i + 1}`).join(', ');
  const where = whereCols
    .map((c, i) => `"${c}" = $${keys.length + i + 1}`)
    .join(' AND ');
  return {
    text: `UPDATE ${table} SET ${sets} WHERE ${where} RETURNING ${returning}`,
    values: [...keys.map((k) => data[k]), ...whereVals],
  };
}
