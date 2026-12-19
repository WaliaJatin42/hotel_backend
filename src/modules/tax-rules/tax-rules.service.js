import { query, tx } from '../../database/db.js';
import { cache, invalidateHotelCache } from '../../common/cache.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';

const TAX_RULE_COLUMNS = `
  id, hotel_id, name, rate_percent, applies_to,
  min_amount, max_amount, is_inclusive,
  valid_from::text AS valid_from,
  valid_to::text AS valid_to,
  created_at
`;

async function ensureHotelExists(executor, hotelId) {
  const { rowCount } = await executor.query(
    `SELECT 1 FROM hotels WHERE id = $1 AND deleted_at IS NULL`,
    [hotelId]
  );
  if (rowCount === 0) {
    throw new AppError(404, 'Hotel not found');
  }
}

async function assertNoOverlap(client, hotelId, candidate, excludeId = null) {
  const { rows } = await client.query(
    `SELECT id, name, applies_to, valid_from::text, valid_to::text
     FROM tax_rules
     WHERE hotel_id = $1
       AND lower(name) = lower($2)
       AND applies_to = $3
       AND ($4::uuid IS NULL OR id <> $4::uuid)
       AND valid_from <= COALESCE($6::date, 'infinity'::date)
       AND COALESCE(valid_to, 'infinity'::date) >= $5::date
       AND COALESCE(min_amount, 0) <= COALESCE($8::numeric, 'Infinity'::numeric)
       AND COALESCE(max_amount, 'Infinity'::numeric) >= COALESCE($7::numeric, 0)
     LIMIT 1`,
    [
      hotelId,
      candidate.name,
      candidate.applies_to,
      excludeId,
      candidate.valid_from,
      candidate.valid_to ?? null,
      candidate.min_amount ?? null,
      candidate.max_amount ?? null,
    ]
  );

  if (rows.length > 0) {
    throw new AppError(
      409,
      'Tax rule overlaps with an existing rule for the same name, applies_to, date range, and amount slab'
    );
  }
}

export async function getEffectiveTaxRules(hotelId, onDate, appliesTo = null) {
  const params = [hotelId, onDate];
  let appliesClause = '';
  if (appliesTo) {
    params.push(appliesTo);
    appliesClause = `AND (applies_to = $3 OR applies_to = 'all')`;
  }

  const { rows } = await query(
    `SELECT ${TAX_RULE_COLUMNS}
     FROM tax_rules
     WHERE hotel_id = $1
       AND valid_from <= $2::date
       AND (valid_to IS NULL OR valid_to >= $2::date)
       ${appliesClause}
     ORDER BY applies_to, name, min_amount NULLS FIRST`,
    params
  );

  return rows;
}

export async function listTaxRules(hotelId, { applies_to, effective_on } = {}) {
  if (!applies_to && !effective_on) {
    const cacheKey = `hotel:${hotelId}:taxrules`;
    const cached = cache.get(cacheKey);
    if (cached) {
      return cached;
    }

    await ensureHotelExists({ query }, hotelId);
    const { rows } = await query(
      `SELECT ${TAX_RULE_COLUMNS}
       FROM tax_rules
       WHERE hotel_id = $1
       ORDER BY applies_to, name, valid_from DESC, min_amount NULLS FIRST`,
      [hotelId]
    );

    cache.set(cacheKey, rows);
    return rows;
  }

  await ensureHotelExists({ query }, hotelId);

  if (effective_on) {
    return getEffectiveTaxRules(hotelId, effective_on, applies_to ?? null);
  }

  const { rows } = await query(
    `SELECT ${TAX_RULE_COLUMNS}
     FROM tax_rules
     WHERE hotel_id = $1 AND applies_to = $2
     ORDER BY name, valid_from DESC, min_amount NULLS FIRST`,
    [hotelId, applies_to]
  );
  return rows;
}

export async function createTaxRule(hotelId, data, actor) {
  const rule = await tx(async (client) => {
    await ensureHotelExists(client, hotelId);
    await assertNoOverlap(client, hotelId, data);

    const { rows } = await client.query(
      `INSERT INTO tax_rules (
         hotel_id, name, rate_percent, applies_to,
         min_amount, max_amount, is_inclusive, valid_from, valid_to
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date, $9::date)
       RETURNING ${TAX_RULE_COLUMNS}`,
      [
        hotelId,
        data.name,
        data.rate_percent,
        data.applies_to,
        data.min_amount ?? null,
        data.max_amount ?? null,
        data.is_inclusive,
        data.valid_from,
        data.valid_to ?? null,
      ]
    );

    return rows[0];
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'tax_rule.create',
    entity: 'tax_rule',
    entityId: rule.id,
    hotelId,
    meta: {
      name: rule.name,
      rate_percent: rule.rate_percent,
      applies_to: rule.applies_to,
      valid_from: rule.valid_from,
      valid_to: rule.valid_to,
    },
  });

  return rule;
}

export async function updateTaxRule(hotelId, id, data, actor) {
  const updated = await tx(async (client) => {
    const { rows: existingRows } = await client.query(
      `SELECT ${TAX_RULE_COLUMNS}
       FROM tax_rules
       WHERE id = $1 AND hotel_id = $2
       FOR UPDATE`,
      [id, hotelId]
    );
    const existing = existingRows[0];
    if (!existing) {
      throw new AppError(404, 'Tax rule not found');
    }

    const merged = {
      name: data.name ?? existing.name,
      rate_percent: data.rate_percent ?? Number(existing.rate_percent),
      applies_to: data.applies_to ?? existing.applies_to,
      min_amount:
        data.min_amount !== undefined
          ? data.min_amount
          : existing.min_amount !== null
            ? Number(existing.min_amount)
            : null,
      max_amount:
        data.max_amount !== undefined
          ? data.max_amount
          : existing.max_amount !== null
            ? Number(existing.max_amount)
            : null,
      is_inclusive: data.is_inclusive ?? existing.is_inclusive,
      valid_from: data.valid_from ?? existing.valid_from,
      valid_to: data.valid_to !== undefined ? data.valid_to : existing.valid_to,
    };

    if (merged.valid_to && merged.valid_to < merged.valid_from) {
      throw new AppError(400, 'valid_to must be on or after valid_from');
    }
    if (
      merged.min_amount !== null &&
      merged.max_amount !== null &&
      merged.max_amount < merged.min_amount
    ) {
      throw new AppError(400, 'max_amount must be greater than or equal to min_amount');
    }

    await assertNoOverlap(client, hotelId, merged, id);

    const { rows } = await client.query(
      `UPDATE tax_rules
       SET name = $3,
           rate_percent = $4,
           applies_to = $5,
           min_amount = $6,
           max_amount = $7,
           is_inclusive = $8,
           valid_from = $9::date,
           valid_to = $10::date
       WHERE id = $1 AND hotel_id = $2
       RETURNING ${TAX_RULE_COLUMNS}`,
      [
        id,
        hotelId,
        merged.name,
        merged.rate_percent,
        merged.applies_to,
        merged.min_amount,
        merged.max_amount,
        merged.is_inclusive,
        merged.valid_from,
        merged.valid_to,
      ]
    );

    return rows[0];
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'tax_rule.update',
    entity: 'tax_rule',
    entityId: id,
    hotelId,
    meta: { updatedFields: Object.keys(data) },
  });

  return updated;
}

export async function deleteTaxRule(hotelId, id, actor) {
  const { rows } = await query(
    `DELETE FROM tax_rules
     WHERE id = $1 AND hotel_id = $2
     RETURNING id, name, applies_to, valid_from::text AS valid_from, valid_to::text AS valid_to`,
    [id, hotelId]
  );

  const deleted = rows[0];
  if (!deleted) {
    throw new AppError(404, 'Tax rule not found');
  }

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'tax_rule.delete',
    entity: 'tax_rule',
    entityId: id,
    hotelId,
    meta: {
      name: deleted.name,
      applies_to: deleted.applies_to,
      valid_from: deleted.valid_from,
      valid_to: deleted.valid_to,
    },
  });
}
