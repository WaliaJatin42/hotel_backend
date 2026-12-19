import { query, tx } from '../../database/db.js';
import { invalidateHotelCache } from '../../common/cache.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';
import { round2, zonedDateTimeToUTC } from '../../common/dates.js';

export function evaluateCancellationPenalty(
  rules,
  { checkInDate, checkInTime = '14:00:00', timezone = 'Asia/Kolkata', now = new Date(), firstNightAmount = 0, totalAmount = 0 }
) {
  if (!Array.isArray(rules) || rules.length === 0) {
    return { fee: 0, matchedRule: null, hoursBeforeCheckIn: null };
  }

  const checkInUtc = zonedDateTimeToUTC(checkInDate, checkInTime, timezone);
  const hoursBeforeCheckIn = (checkInUtc.getTime() - now.getTime()) / (60 * 60 * 1000);

  const sorted = [...rules].sort((a, b) => b.hours_before - a.hours_before);
  let matched = sorted.find((rule) => hoursBeforeCheckIn >= rule.hours_before);
  if (!matched) {
    matched = sorted[sorted.length - 1];
  }

  let fee = 0;
  if (matched.penalty === 'first_night') {
    fee = round2(Math.min(firstNightAmount, totalAmount));
  } else if (matched.penalty === 'percent') {
    fee = round2(totalAmount * (Number(matched.value) / 100));
  } else if (matched.penalty === 'full_stay') {
    fee = round2(totalAmount);
  } else if (matched.penalty === 'fixed') {
    fee = round2(Math.min(Number(matched.value), totalAmount));
  }

  return { fee, matchedRule: matched, hoursBeforeCheckIn: round2(hoursBeforeCheckIn) };
}

export async function listPolicies(hotelId) {
  const { rows } = await query(
    `SELECT id, hotel_id, name, description, rules, is_active, created_at
     FROM cancellation_policies
     WHERE hotel_id = $1
     ORDER BY name`,
    [hotelId]
  );
  return rows;
}

export async function createPolicy(hotelId, data, actor) {
  const { rowCount } = await query(
    `SELECT 1 FROM hotels WHERE id = $1 AND deleted_at IS NULL`,
    [hotelId]
  );
  if (rowCount === 0) {
    throw new AppError(404, 'Hotel not found');
  }

  const { rows } = await query(
    `INSERT INTO cancellation_policies (hotel_id, name, description, rules, is_active)
     VALUES ($1, $2, $3, $4::jsonb, $5)
     RETURNING id, hotel_id, name, description, rules, is_active, created_at`,
    [hotelId, data.name, data.description ?? null, JSON.stringify(data.rules), data.is_active]
  );
  const policy = rows[0];

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'cancellation_policy.create',
    entity: 'cancellation_policy',
    entityId: policy.id,
    hotelId,
    meta: { name: policy.name },
  });
  return policy;
}

export async function updatePolicy(hotelId, id, data, actor) {
  const updated = await tx(async (client) => {
    const { rows: existingRows } = await client.query(
      `SELECT id, name, description, rules, is_active
       FROM cancellation_policies
       WHERE id = $1 AND hotel_id = $2
       FOR UPDATE`,
      [id, hotelId]
    );
    const existing = existingRows[0];
    if (!existing) {
      throw new AppError(404, 'Cancellation policy not found');
    }

    const nextRules = data.rules !== undefined ? data.rules : existing.rules;
    const { rows } = await client.query(
      `UPDATE cancellation_policies
       SET name = $3,
           description = $4,
           rules = $5::jsonb,
           is_active = $6
       WHERE id = $1 AND hotel_id = $2
       RETURNING id, hotel_id, name, description, rules, is_active, created_at`,
      [
        id,
        hotelId,
        data.name ?? existing.name,
        data.description !== undefined ? data.description : existing.description,
        JSON.stringify(nextRules),
        data.is_active ?? existing.is_active,
      ]
    );
    return rows[0];
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'cancellation_policy.update',
    entity: 'cancellation_policy',
    entityId: id,
    hotelId,
    meta: { updatedFields: Object.keys(data) },
  });
  return updated;
}

export async function deletePolicy(hotelId, id, actor) {
  const { rows } = await query(
    `DELETE FROM cancellation_policies
     WHERE id = $1 AND hotel_id = $2
     RETURNING id, name`,
    [id, hotelId]
  );
  const deleted = rows[0];
  if (!deleted) {
    throw new AppError(404, 'Cancellation policy not found');
  }

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'cancellation_policy.delete',
    entity: 'cancellation_policy',
    entityId: id,
    hotelId,
    meta: { name: deleted.name },
  });
}
