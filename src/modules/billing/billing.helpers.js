import crypto from 'node:crypto';
import { getHotelLocalDate, round2 } from '../../common/dates.js';

export const STARTER_CHARGE_CODES = [
  { code: 'ROOM', name: 'Room Charge', category: 'room', tax_applies_to: 'room', department: 'Rooms' },
  { code: 'ROOM_TAX', name: 'Room Tax', category: 'tax', tax_applies_to: null, department: 'Tax' },
  { code: 'FOOD', name: 'Food & Dining', category: 'food', tax_applies_to: 'food', department: 'F&B' },
  { code: 'MINIBAR', name: 'Minibar', category: 'minibar', tax_applies_to: 'food', department: 'F&B' },
  { code: 'LAUNDRY', name: 'Laundry', category: 'laundry', tax_applies_to: 'service', department: 'Housekeeping' },
  { code: 'CANCEL_FEE', name: 'Cancellation Fee', category: 'fee', tax_applies_to: 'service', department: 'Front Desk' },
  { code: 'NOSHOW_FEE', name: 'No-Show Fee', category: 'fee', tax_applies_to: 'service', department: 'Front Desk' },
  { code: 'CASH', name: 'Cash Payment', category: 'payment', tax_applies_to: null, department: 'Cashier' },
  { code: 'CARD', name: 'Card Payment', category: 'payment', tax_applies_to: null, department: 'Cashier' },
  { code: 'UPI', name: 'UPI Payment', category: 'payment', tax_applies_to: null, department: 'Cashier' },
  { code: 'ADJUST', name: 'Adjustment', category: 'adjustment', tax_applies_to: null, department: 'Cashier' },
];

export function generateFolioNo(hotelCode = 'HTL') {
  return `FOL-${hotelCode.toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

export function getFiscalYear(dateStr) {
  const [year, month] = dateStr.split('-').map(Number);
  const startYear = month >= 4 ? year : year - 1;
  const endYearShort = String((startYear + 1) % 100).padStart(2, '0');
  return `${startYear}-${endYearShort}`;
}

export function calculateTaxesForCharge(amount, unitAmount, taxRules) {
  const lines = [];
  let exclusiveTotal = 0;
  let taxTotal = 0;

  for (const rule of taxRules) {
    const minA = rule.min_amount !== null ? Number(rule.min_amount) : 0;
    const maxA = rule.max_amount !== null ? Number(rule.max_amount) : Number.POSITIVE_INFINITY;
    if (unitAmount < minA || unitAmount > maxA) continue;

    const rate = Number(rule.rate_percent);
    const taxAmount = rule.is_inclusive
      ? round2(amount - amount / (1 + rate / 100))
      : round2(amount * (rate / 100));

    if (taxAmount > 0) {
      lines.push({
        tax_rule_id: rule.id,
        name: rule.name,
        rate_percent: rate,
        is_inclusive: rule.is_inclusive,
        amount: taxAmount,
      });
      taxTotal = round2(taxTotal + taxAmount);
      if (!rule.is_inclusive) {
        exclusiveTotal = round2(exclusiveTotal + taxAmount);
      }
    }
  }

  return { lines, taxTotal, exclusiveTotal };
}

export async function getOrInitBusinessDate(executor, hotelId) {
  const { rows } = await executor.query(
    `SELECT business_date::text AS business_date FROM hotel_business_dates WHERE hotel_id = $1`,
    [hotelId]
  );
  if (rows[0]) return rows[0].business_date;

  const { rows: hotelRows } = await executor.query(
    `SELECT timezone FROM hotels WHERE id = $1`,
    [hotelId]
  );
  const today = getHotelLocalDate(hotelRows[0]?.timezone || 'Asia/Kolkata');
  await executor.query(
    `INSERT INTO hotel_business_dates (hotel_id, business_date)
     VALUES ($1, $2::date)
     ON CONFLICT (hotel_id) DO NOTHING`,
    [hotelId, today]
  );
  const retry = await executor.query(
    `SELECT business_date::text AS business_date FROM hotel_business_dates WHERE hotel_id = $1`,
    [hotelId]
  );
  return retry.rows[0].business_date;
}

export async function ensureStarterChargeCodes(executor, hotelId) {
  for (const cc of STARTER_CHARGE_CODES) {
    await executor.query(
      `INSERT INTO charge_codes (hotel_id, code, name, category, tax_applies_to, department)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (hotel_id, code) DO NOTHING`,
      [hotelId, cc.code, cc.name, cc.category, cc.tax_applies_to, cc.department]
    );
  }
}

export async function getChargeCodeByCode(executor, hotelId, code) {
  const { rows } = await executor.query(
    `SELECT id, code, name, category, tax_applies_to
     FROM charge_codes
     WHERE hotel_id = $1 AND upper(code) = upper($2)`,
    [hotelId, code]
  );
  return rows[0] ?? null;
}

export { round2 };
