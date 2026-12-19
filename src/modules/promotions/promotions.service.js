import { query, tx } from '../../database/db.js';
import { invalidateHotelCache } from '../../common/cache.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';

function mapUniqueError(err, msg) {
  if (err?.code === '23505') {
    throw new AppError(409, msg);
  }
  throw err;
}

const PROMO_COLUMNS = `
  id, hotel_id, code, name, discount_type, discount_value,
  booking_from::text AS booking_from, booking_to::text AS booking_to,
  stay_from::text AS stay_from, stay_to::text AS stay_to,
  min_nights, usage_limit, used_count, is_stackable, is_active, created_at
`;

async function ensureHotelExists(executor, hotelId) {
  const { rowCount } = await executor.query(
    `SELECT 1 FROM hotels WHERE id = $1 AND deleted_at IS NULL`,
    [hotelId]
  );
  if (rowCount === 0) throw new AppError(404, 'Hotel not found');
}

async function replacePromotionScopes(client, promoId, hotelId, scopes) {
  const planIds = [...new Set(scopes.map((s) => s.rate_plan_id).filter(Boolean))];
  if (planIds.length > 0) {
    const { rows } = await client.query(
      `SELECT id FROM rate_plans WHERE id = ANY($1::uuid[]) AND hotel_id = $2 AND deleted_at IS NULL`,
      [planIds, hotelId]
    );
    if (rows.length !== planIds.length) {
      throw new AppError(400, 'One or more rate plans in scopes do not belong to this hotel');
    }
  }

  const rtIds = [...new Set(scopes.map((s) => s.room_type_id).filter(Boolean))];
  if (rtIds.length > 0) {
    const { rows } = await client.query(
      `SELECT id FROM room_types WHERE id = ANY($1::uuid[]) AND hotel_id = $2 AND deleted_at IS NULL`,
      [rtIds, hotelId]
    );
    if (rows.length !== rtIds.length) {
      throw new AppError(400, 'One or more room types in scopes do not belong to this hotel');
    }
  }

  await client.query(`DELETE FROM promotion_scopes WHERE promotion_id = $1`, [promoId]);
  if (scopes.length > 0) {
    await client.query(
      `INSERT INTO promotion_scopes (promotion_id, rate_plan_id, room_type_id)
       SELECT $1, rp, rt
       FROM unnest($2::uuid[], $3::uuid[]) AS t(rp, rt)`,
      [
        promoId,
        scopes.map((s) => s.rate_plan_id ?? null),
        scopes.map((s) => s.room_type_id ?? null),
      ]
    );
  }
}

export async function listPromotions(hotelId) {
  await ensureHotelExists({ query }, hotelId);
  const { rows } = await query(
    `SELECT p.id, p.hotel_id, p.code, p.name, p.discount_type, p.discount_value,
            p.booking_from::text AS booking_from, p.booking_to::text AS booking_to,
            p.stay_from::text AS stay_from, p.stay_to::text AS stay_to,
            p.min_nights, p.usage_limit, p.used_count, p.is_stackable, p.is_active, p.created_at,
            ps.rate_plan_id, ps.room_type_id
     FROM promotions p
     LEFT JOIN promotion_scopes ps ON ps.promotion_id = p.id
     WHERE p.hotel_id = $1
     ORDER BY p.created_at DESC`,
    [hotelId]
  );

  const map = new Map();
  for (const row of rows) {
    let promo = map.get(row.id);
    if (!promo) {
      promo = {
        id: row.id,
        hotel_id: row.hotel_id,
        code: row.code,
        name: row.name,
        discount_type: row.discount_type,
        discount_value: row.discount_value,
        booking_from: row.booking_from,
        booking_to: row.booking_to,
        stay_from: row.stay_from,
        stay_to: row.stay_to,
        min_nights: row.min_nights,
        usage_limit: row.usage_limit,
        used_count: row.used_count,
        is_stackable: row.is_stackable,
        is_active: row.is_active,
        created_at: row.created_at,
        scopes: [],
      };
      map.set(row.id, promo);
    }
    if (row.rate_plan_id !== null || row.room_type_id !== null) {
      promo.scopes.push({ rate_plan_id: row.rate_plan_id, room_type_id: row.room_type_id });
    }
  }
  return Array.from(map.values());
}

export async function getEligiblePromotions(
  hotelId,
  { bookingDate, checkIn, checkOut, nights, ratePlanId, roomTypeId, promoCode = null },
  executor = { query }
) {
  const { rows } = await executor.query(
    `SELECT p.id, p.code, p.name, p.discount_type, p.discount_value,
            p.is_stackable, p.usage_limit, p.used_count,
            ps.rate_plan_id, ps.room_type_id
     FROM promotions p
     LEFT JOIN promotion_scopes ps ON ps.promotion_id = p.id
     WHERE p.hotel_id = $1
       AND p.is_active = TRUE
       AND p.min_nights <= $2
       AND (p.usage_limit IS NULL OR p.used_count < p.usage_limit)
       AND (p.booking_from IS NULL OR p.booking_from <= $3::date)
       AND (p.booking_to IS NULL OR p.booking_to >= $3::date)
       AND (p.stay_from IS NULL OR p.stay_from <= $4::date)
       AND (p.stay_to IS NULL OR p.stay_to >= ($5::date - INTERVAL '1 day')::date)
       AND (
         (p.code IS NULL)
         OR ($6::text IS NOT NULL AND lower(p.code) = lower($6::text))
       )`,
    [hotelId, nights, bookingDate, checkIn, checkOut, promoCode]
  );

  const byId = new Map();
  for (const row of rows) {
    let promo = byId.get(row.id);
    if (!promo) {
      promo = {
        id: row.id,
        code: row.code,
        name: row.name,
        discount_type: row.discount_type,
        discount_value: Number(row.discount_value),
        is_stackable: row.is_stackable,
        usage_limit: row.usage_limit,
        used_count: row.used_count,
        scopes: [],
      };
      byId.set(row.id, promo);
    }
    if (row.rate_plan_id !== null || row.room_type_id !== null) {
      promo.scopes.push({ rate_plan_id: row.rate_plan_id, room_type_id: row.room_type_id });
    }
  }

  return Array.from(byId.values()).filter((promo) => {
    if (promo.scopes.length === 0) return true;
    return promo.scopes.some(
      (s) =>
        (s.rate_plan_id === null || s.rate_plan_id === ratePlanId) &&
        (s.room_type_id === null || s.room_type_id === roomTypeId)
    );
  });
}

// Atomic conditional usage increment prevents exceeding usage_limit under concurrency.
export async function consumePromotionUsage(client, promotionId) {
  const res = await client.query(
    `UPDATE promotions
     SET used_count = used_count + 1
     WHERE id = $1
       AND is_active = TRUE
       AND (usage_limit IS NULL OR used_count < usage_limit)
     RETURNING id`,
    [promotionId]
  );
  if (res.rowCount === 0) {
    throw new AppError(409, 'Promotion usage limit has been reached');
  }
}

export async function createPromotion(hotelId, data, actor) {
  let promo;
  try {
    promo = await tx(async (client) => {
      await ensureHotelExists(client, hotelId);
      const { rows } = await client.query(
        `INSERT INTO promotions (
           hotel_id, code, name, discount_type, discount_value,
           booking_from, booking_to, stay_from, stay_to,
           min_nights, usage_limit, is_stackable, is_active
         )
         VALUES ($1,$2,$3,$4,$5,$6::date,$7::date,$8::date,$9::date,$10,$11,$12,$13)
         RETURNING ${PROMO_COLUMNS}`,
        [
          hotelId,
          data.code ?? null,
          data.name,
          data.discount_type,
          data.discount_value,
          data.booking_from ?? null,
          data.booking_to ?? null,
          data.stay_from ?? null,
          data.stay_to ?? null,
          data.min_nights,
          data.usage_limit ?? null,
          data.is_stackable,
          data.is_active,
        ]
      );
      const row = rows[0];
      await replacePromotionScopes(client, row.id, hotelId, data.scopes);
      return { ...row, scopes: data.scopes };
    });
  } catch (err) {
    mapUniqueError(err, 'Promotion code already exists for this hotel');
  }

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'promotion.create',
    entity: 'promotion',
    entityId: promo.id,
    hotelId,
    meta: { code: promo.code, name: promo.name, discount_type: promo.discount_type, discount_value: promo.discount_value },
  });
  return promo;
}

export async function updatePromotion(hotelId, id, data, actor) {
  let updated;
  try {
    updated = await tx(async (client) => {
      const { rows: existingRows } = await client.query(
        `SELECT ${PROMO_COLUMNS} FROM promotions WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
        [id, hotelId]
      );
      const existing = existingRows[0];
      if (!existing) throw new AppError(404, 'Promotion not found');

      const nextType = data.discount_type ?? existing.discount_type;
      const nextVal = data.discount_value ?? Number(existing.discount_value);
      if (nextType === 'percent' && nextVal > 100) {
        throw new AppError(400, 'Percent discount cannot exceed 100');
      }

      const { rows } = await client.query(
        `UPDATE promotions
         SET code = $3, name = $4, discount_type = $5, discount_value = $6,
             booking_from = $7::date, booking_to = $8::date,
             stay_from = $9::date, stay_to = $10::date,
             min_nights = $11, usage_limit = $12, is_stackable = $13, is_active = $14
         WHERE id = $1 AND hotel_id = $2
         RETURNING ${PROMO_COLUMNS}`,
        [
          id,
          hotelId,
          data.code !== undefined ? data.code : existing.code,
          data.name ?? existing.name,
          nextType,
          nextVal,
          data.booking_from !== undefined ? data.booking_from : existing.booking_from,
          data.booking_to !== undefined ? data.booking_to : existing.booking_to,
          data.stay_from !== undefined ? data.stay_from : existing.stay_from,
          data.stay_to !== undefined ? data.stay_to : existing.stay_to,
          data.min_nights ?? existing.min_nights,
          data.usage_limit !== undefined ? data.usage_limit : existing.usage_limit,
          data.is_stackable ?? existing.is_stackable,
          data.is_active ?? existing.is_active,
        ]
      );

      if (data.scopes !== undefined) {
        await replacePromotionScopes(client, id, hotelId, data.scopes);
      }

      return rows[0];
    });
  } catch (err) {
    mapUniqueError(err, 'Promotion code already exists for this hotel');
  }

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'promotion.update',
    entity: 'promotion',
    entityId: id,
    hotelId,
    meta: { updatedFields: Object.keys(data) },
  });
  return updated;
}

export async function deletePromotion(hotelId, id, actor) {
  const { rows } = await query(
    `DELETE FROM promotions WHERE id = $1 AND hotel_id = $2 RETURNING id, code, name`,
    [id, hotelId]
  );
  if (rows.length === 0) throw new AppError(404, 'Promotion not found');

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'promotion.delete',
    entity: 'promotion',
    entityId: id,
    hotelId,
    meta: { code: rows[0].code, name: rows[0].name },
  });
}

async function replacePackageRatePlans(client, packageId, hotelId, links) {
  const planIds = [...new Set(links.map((l) => l.rate_plan_id))];
  if (planIds.length > 0) {
    const { rows } = await client.query(
      `SELECT id FROM rate_plans WHERE id = ANY($1::uuid[]) AND hotel_id = $2 AND deleted_at IS NULL`,
      [planIds, hotelId]
    );
    if (rows.length !== planIds.length) {
      throw new AppError(400, 'One or more rate plans do not belong to this hotel');
    }
  }

  await client.query(`DELETE FROM package_rate_plans WHERE package_id = $1`, [packageId]);
  if (links.length > 0) {
    const deduped = Array.from(new Map(links.map((l) => [l.rate_plan_id, l])).values());
    await client.query(
      `INSERT INTO package_rate_plans (package_id, rate_plan_id, is_included)
       SELECT $1, rp, inc
       FROM unnest($2::uuid[], $3::boolean[]) AS t(rp, inc)`,
      [
        packageId,
        deduped.map((l) => l.rate_plan_id),
        deduped.map((l) => l.is_included),
      ]
    );
  }
}

export async function listPackages(hotelId) {
  await ensureHotelExists({ query }, hotelId);
  const { rows } = await query(
    `SELECT pk.id, pk.hotel_id, pk.code, pk.name, pk.description,
            pk.price, pk.pricing_mode, pk.is_active,
            prp.rate_plan_id, prp.is_included
     FROM packages pk
     LEFT JOIN package_rate_plans prp ON prp.package_id = pk.id
     WHERE pk.hotel_id = $1
     ORDER BY pk.code`,
    [hotelId]
  );

  const map = new Map();
  for (const row of rows) {
    let pkg = map.get(row.id);
    if (!pkg) {
      pkg = {
        id: row.id,
        hotel_id: row.hotel_id,
        code: row.code,
        name: row.name,
        description: row.description,
        price: row.price,
        pricing_mode: row.pricing_mode,
        is_active: row.is_active,
        rate_plan_links: [],
      };
      map.set(row.id, pkg);
    }
    if (row.rate_plan_id) {
      pkg.rate_plan_links.push({
        rate_plan_id: row.rate_plan_id,
        is_included: row.is_included,
      });
    }
  }
  return Array.from(map.values());
}

export async function createPackage(hotelId, data, actor) {
  let pkg;
  try {
    pkg = await tx(async (client) => {
      await ensureHotelExists(client, hotelId);
      const { rows } = await client.query(
        `INSERT INTO packages (hotel_id, code, name, description, price, pricing_mode, is_active)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, hotel_id, code, name, description, price, pricing_mode, is_active`,
        [hotelId, data.code, data.name, data.description ?? null, data.price, data.pricing_mode, data.is_active]
      );
      const row = rows[0];
      await replacePackageRatePlans(client, row.id, hotelId, data.rate_plan_links);
      return { ...row, rate_plan_links: data.rate_plan_links };
    });
  } catch (err) {
    mapUniqueError(err, 'Package code already exists for this hotel');
  }

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'package.create',
    entity: 'package',
    entityId: pkg.id,
    hotelId,
    meta: { code: pkg.code, name: pkg.name, price: pkg.price },
  });
  return pkg;
}

export async function updatePackage(hotelId, id, data, actor) {
  let updated;
  try {
    updated = await tx(async (client) => {
      const { rows: existingRows } = await client.query(
        `SELECT * FROM packages WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
        [id, hotelId]
      );
      const existing = existingRows[0];
      if (!existing) throw new AppError(404, 'Package not found');

      const { rows } = await client.query(
        `UPDATE packages
         SET code = $3, name = $4, description = $5,
             price = $6, pricing_mode = $7, is_active = $8
         WHERE id = $1 AND hotel_id = $2
         RETURNING id, hotel_id, code, name, description, price, pricing_mode, is_active`,
        [
          id,
          hotelId,
          data.code ?? existing.code,
          data.name ?? existing.name,
          data.description !== undefined ? data.description : existing.description,
          data.price ?? existing.price,
          data.pricing_mode ?? existing.pricing_mode,
          data.is_active ?? existing.is_active,
        ]
      );

      if (data.rate_plan_links !== undefined) {
        await replacePackageRatePlans(client, id, hotelId, data.rate_plan_links);
      }

      return rows[0];
    });
  } catch (err) {
    mapUniqueError(err, 'Package code already exists for this hotel');
  }

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'package.update',
    entity: 'package',
    entityId: id,
    hotelId,
    meta: { updatedFields: Object.keys(data) },
  });
  return updated;
}

export async function deletePackage(hotelId, id, actor) {
  const { rows } = await query(
    `DELETE FROM packages WHERE id = $1 AND hotel_id = $2 RETURNING id, code, name`,
    [id, hotelId]
  );
  if (rows.length === 0) throw new AppError(404, 'Package not found');

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'package.delete',
    entity: 'package',
    entityId: id,
    hotelId,
    meta: { code: rows[0].code, name: rows[0].name },
  });
}
