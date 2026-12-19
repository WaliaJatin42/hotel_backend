import { query, tx } from '../../database/db.js';
import { invalidateHotelCache } from '../../common/cache.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';

async function ensureHotelExists(executor, hotelId) {
  const { rowCount } = await executor.query(
    `SELECT 1 FROM hotels WHERE id = $1 AND deleted_at IS NULL`,
    [hotelId]
  );
  if (rowCount === 0) {
    throw new AppError(404, 'Hotel not found');
  }
}

export async function listSeasons(hotelId) {
  await ensureHotelExists({ query }, hotelId);
  const { rows } = await query(
    `SELECT s.id, s.hotel_id, s.name, s.start_date::text AS start_date,
            s.end_date::text AS end_date, s.priority, s.days_of_week,
            sr.rate_plan_id, sr.room_type_id, sr.base_rate, sr.extra_adult_rate, sr.extra_child_rate
     FROM seasons s
     LEFT JOIN season_rates sr ON sr.season_id = s.id
     WHERE s.hotel_id = $1
     ORDER BY s.priority DESC, s.start_date ASC`,
    [hotelId]
  );

  const map = new Map();
  for (const row of rows) {
    let season = map.get(row.id);
    if (!season) {
      season = {
        id: row.id,
        hotel_id: row.hotel_id,
        name: row.name,
        start_date: row.start_date,
        end_date: row.end_date,
        priority: row.priority,
        days_of_week: row.days_of_week,
        rates: [],
      };
      map.set(row.id, season);
    }
    if (row.rate_plan_id) {
      season.rates.push({
        rate_plan_id: row.rate_plan_id,
        room_type_id: row.room_type_id,
        base_rate: row.base_rate,
        extra_adult_rate: row.extra_adult_rate,
        extra_child_rate: row.extra_child_rate,
      });
    }
  }
  return Array.from(map.values());
}

export async function createSeason(hotelId, data, actor) {
  await ensureHotelExists({ query }, hotelId);
  const uniqueDays = [...new Set(data.days_of_week)].sort((a, b) => a - b);

  const { rows } = await query(
    `INSERT INTO seasons (hotel_id, name, start_date, end_date, priority, days_of_week)
     VALUES ($1, $2, $3::date, $4::date, $5, $6::smallint[])
     RETURNING id, hotel_id, name, start_date::text AS start_date,
               end_date::text AS end_date, priority, days_of_week`,
    [hotelId, data.name, data.start_date, data.end_date, data.priority, uniqueDays]
  );
  const season = rows[0];

  await writeAuditLog({
    actorId: actor.id,
    action: 'season.create',
    entity: 'season',
    entityId: season.id,
    hotelId,
    meta: { name: season.name, start_date: season.start_date, end_date: season.end_date, priority: season.priority },
  });

  return { ...season, rates: [] };
}

export async function replaceSeasonRates(hotelId, seasonId, rates, actor) {
  const dedupedMap = new Map();
  for (const r of rates) {
    dedupedMap.set(`${r.rate_plan_id}:${r.room_type_id}`, r);
  }
  const deduped = Array.from(dedupedMap.values());

  const saved = await tx(async (client) => {
    const { rowCount } = await client.query(
      `SELECT 1 FROM seasons WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [seasonId, hotelId]
    );
    if (rowCount === 0) {
      throw new AppError(404, 'Season not found');
    }

    const planIds = [...new Set(deduped.map((r) => r.rate_plan_id))];
    if (planIds.length > 0) {
      const { rows } = await client.query(
        `SELECT id FROM rate_plans WHERE id = ANY($1::uuid[]) AND hotel_id = $2 AND deleted_at IS NULL`,
        [planIds, hotelId]
      );
      if (rows.length !== planIds.length) {
        throw new AppError(400, 'One or more rate plans do not belong to this hotel');
      }
    }

    const rtIds = [...new Set(deduped.map((r) => r.room_type_id))];
    if (rtIds.length > 0) {
      const { rows } = await client.query(
        `SELECT id FROM room_types WHERE id = ANY($1::uuid[]) AND hotel_id = $2 AND deleted_at IS NULL`,
        [rtIds, hotelId]
      );
      if (rows.length !== rtIds.length) {
        throw new AppError(400, 'One or more room types do not belong to this hotel');
      }
    }

    await client.query(`DELETE FROM season_rates WHERE season_id = $1`, [seasonId]);

    if (deduped.length > 0) {
      await client.query(
        `INSERT INTO season_rates (season_id, rate_plan_id, room_type_id, base_rate, extra_adult_rate, extra_child_rate)
         SELECT $1, rp, rt, br, ea, ec
         FROM unnest($2::uuid[], $3::uuid[], $4::numeric[], $5::numeric[], $6::numeric[])
           AS t(rp, rt, br, ea, ec)`,
        [
          seasonId,
          deduped.map((r) => r.rate_plan_id),
          deduped.map((r) => r.room_type_id),
          deduped.map((r) => r.base_rate),
          deduped.map((r) => r.extra_adult_rate),
          deduped.map((r) => r.extra_child_rate),
        ]
      );
    }

    const { rows } = await client.query(
      `SELECT rate_plan_id, room_type_id, base_rate, extra_adult_rate, extra_child_rate
       FROM season_rates
       WHERE season_id = $1`,
      [seasonId]
    );
    return rows;
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'season.replace_rates',
    entity: 'season',
    entityId: seasonId,
    hotelId,
    meta: { count: saved.length },
  });

  return saved;
}

export async function generateDailyRates(hotelId, { from, to, ratePlanIds, roomTypeIds }, actor = null) {
  const filterPlans = ratePlanIds && ratePlanIds.length > 0 ? [...new Set(ratePlanIds)] : null;
  const filterRooms = roomTypeIds && roomTypeIds.length > 0 ? [...new Set(roomTypeIds)] : null;

  const result = await tx(async (client) => {
    await ensureHotelExists(client, hotelId);

    // Highest priority matching season wins; existing manual overrides are never overwritten.
    const upserted = await client.query(
      `WITH resolved AS (
         SELECT DISTINCT ON (sr.rate_plan_id, sr.room_type_id, d::date)
           $1::uuid AS hotel_id,
           sr.rate_plan_id,
           sr.room_type_id,
           d::date AS stay_date,
           sr.base_rate,
           sr.extra_adult_rate,
           sr.extra_child_rate
         FROM generate_series($2::date, $3::date, INTERVAL '1 day') AS d
         JOIN seasons s
           ON s.hotel_id = $1
          AND d::date BETWEEN s.start_date AND s.end_date
          AND EXTRACT(ISODOW FROM d)::smallint = ANY(s.days_of_week)
         JOIN season_rates sr ON sr.season_id = s.id
         WHERE ($4::uuid[] IS NULL OR sr.rate_plan_id = ANY($4::uuid[]))
           AND ($5::uuid[] IS NULL OR sr.room_type_id = ANY($5::uuid[]))
         ORDER BY sr.rate_plan_id, sr.room_type_id, d::date, s.priority DESC, s.start_date DESC
       )
       INSERT INTO daily_rates (
         hotel_id, rate_plan_id, room_type_id, stay_date,
         base_rate, extra_adult_rate, extra_child_rate, is_override
       )
       SELECT hotel_id, rate_plan_id, room_type_id, stay_date,
              base_rate, extra_adult_rate, extra_child_rate, FALSE
       FROM resolved
       ON CONFLICT (rate_plan_id, room_type_id, stay_date) DO UPDATE
         SET base_rate = EXCLUDED.base_rate,
             extra_adult_rate = EXCLUDED.extra_adult_rate,
             extra_child_rate = EXCLUDED.extra_child_rate
       WHERE daily_rates.is_override = FALSE`,
      [hotelId, from, to, filterPlans, filterRooms]
    );

    return { affected: upserted.rowCount };
  });

  invalidateHotelCache(hotelId);
  if (actor) {
    await writeAuditLog({
      actorId: actor.id,
      action: 'daily_rates.generate',
      entity: 'daily_rate',
      hotelId,
      meta: { from, to, affected: result.affected },
    });
  }

  return result;
}

export async function listDailyRates(hotelId, { from, to, ratePlanId, roomTypeId }) {
  await ensureHotelExists({ query }, hotelId);

  const conditions = ['dr.hotel_id = $1', 'dr.stay_date BETWEEN $2::date AND $3::date'];
  const params = [hotelId, from, to];

  if (ratePlanId) {
    params.push(ratePlanId);
    conditions.push(`dr.rate_plan_id = $${params.length}`);
  }
  if (roomTypeId) {
    params.push(roomTypeId);
    conditions.push(`dr.room_type_id = $${params.length}`);
  }

  const { rows } = await query(
    `SELECT dr.hotel_id, dr.rate_plan_id, rp.code AS rate_plan_code,
            dr.room_type_id, rt.code AS room_type_code,
            dr.stay_date::text AS stay_date,
            dr.base_rate, dr.extra_adult_rate, dr.extra_child_rate,
            dr.is_override, dr.stop_sell, dr.closed_to_arrival,
            dr.closed_to_departure, dr.min_los, dr.max_los
     FROM daily_rates dr
     JOIN rate_plans rp ON rp.id = dr.rate_plan_id
     JOIN room_types rt ON rt.id = dr.room_type_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY dr.stay_date ASC, rp.code ASC, rt.code ASC`,
    params
  );

  return rows;
}

export async function bulkUpdateDailyRates(hotelId, data, actor) {
  const uniqueRtIds = [...new Set(data.roomTypeIds)];
  const setsRate =
    data.base_rate !== undefined ||
    data.extra_adult_rate !== undefined ||
    data.extra_child_rate !== undefined;
  const nextOverrideFlag =
    data.is_override !== undefined ? data.is_override : setsRate ? true : null;

  const updated = await tx(async (client) => {
    await ensureHotelExists(client, hotelId);

    const { rowCount: rpOk } = await client.query(
      `SELECT 1 FROM rate_plans WHERE id = $1 AND hotel_id = $2 AND deleted_at IS NULL`,
      [data.rate_plan_id, hotelId]
    );
    if (rpOk === 0) {
      throw new AppError(400, 'Rate plan does not belong to this hotel');
    }

    const { rows: rtRows } = await client.query(
      `SELECT id FROM room_types WHERE id = ANY($1::uuid[]) AND hotel_id = $2 AND deleted_at IS NULL`,
      [uniqueRtIds, hotelId]
    );
    if (rtRows.length !== uniqueRtIds.length) {
      throw new AppError(400, 'One or more room types do not belong to this hotel');
    }

    if (data.base_rate !== undefined) {
      const { rows } = await client.query(
        `INSERT INTO daily_rates (
           hotel_id, rate_plan_id, room_type_id, stay_date,
           base_rate, extra_adult_rate, extra_child_rate, is_override,
           stop_sell, closed_to_arrival, closed_to_departure, min_los, max_los
         )
         SELECT
           $1, $2, rt_id, d::date,
           $6, COALESCE($7::numeric, 0), COALESCE($8::numeric, 0), COALESCE($9::boolean, TRUE),
           COALESCE($10::boolean, FALSE), COALESCE($11::boolean, FALSE), COALESCE($12::boolean, FALSE),
           $13::smallint, $14::smallint
         FROM unnest($5::uuid[]) AS rt_id
         CROSS JOIN generate_series($3::date, $4::date, INTERVAL '1 day') AS d
         ON CONFLICT (rate_plan_id, room_type_id, stay_date) DO UPDATE
           SET base_rate = EXCLUDED.base_rate,
               extra_adult_rate = COALESCE($7::numeric, daily_rates.extra_adult_rate),
               extra_child_rate = COALESCE($8::numeric, daily_rates.extra_child_rate),
               is_override = COALESCE($9::boolean, daily_rates.is_override),
               stop_sell = COALESCE($10::boolean, daily_rates.stop_sell),
               closed_to_arrival = COALESCE($11::boolean, daily_rates.closed_to_arrival),
               closed_to_departure = COALESCE($12::boolean, daily_rates.closed_to_departure),
               min_los = CASE WHEN $15::boolean THEN $13::smallint ELSE daily_rates.min_los END,
               max_los = CASE WHEN $16::boolean THEN $14::smallint ELSE daily_rates.max_los END
         RETURNING hotel_id, rate_plan_id, room_type_id, stay_date::text AS stay_date,
                   base_rate, extra_adult_rate, extra_child_rate, is_override,
                   stop_sell, closed_to_arrival, closed_to_departure, min_los, max_los`,
        [
          hotelId,
          data.rate_plan_id,
          data.from,
          data.to,
          uniqueRtIds,
          data.base_rate,
          data.extra_adult_rate ?? null,
          data.extra_child_rate ?? null,
          nextOverrideFlag,
          data.stop_sell ?? null,
          data.closed_to_arrival ?? null,
          data.closed_to_departure ?? null,
          data.min_los ?? null,
          data.max_los ?? null,
          data.min_los !== undefined,
          data.max_los !== undefined,
        ]
      );
      return rows;
    }

    const { rows } = await client.query(
      `UPDATE daily_rates
       SET extra_adult_rate = COALESCE($6::numeric, extra_adult_rate),
           extra_child_rate = COALESCE($7::numeric, extra_child_rate),
           is_override = COALESCE($8::boolean, is_override),
           stop_sell = COALESCE($9::boolean, stop_sell),
           closed_to_arrival = COALESCE($10::boolean, closed_to_arrival),
           closed_to_departure = COALESCE($11::boolean, closed_to_departure),
           min_los = CASE WHEN $14::boolean THEN $12::smallint ELSE min_los END,
           max_los = CASE WHEN $15::boolean THEN $13::smallint ELSE max_los END
       WHERE hotel_id = $1
         AND rate_plan_id = $2
         AND room_type_id = ANY($5::uuid[])
         AND stay_date BETWEEN $3::date AND $4::date
       RETURNING hotel_id, rate_plan_id, room_type_id, stay_date::text AS stay_date,
                 base_rate, extra_adult_rate, extra_child_rate, is_override,
                 stop_sell, closed_to_arrival, closed_to_departure, min_los, max_los`,
      [
        hotelId,
        data.rate_plan_id,
        data.from,
        data.to,
        uniqueRtIds,
        data.extra_adult_rate ?? null,
        data.extra_child_rate ?? null,
        nextOverrideFlag,
        data.stop_sell ?? null,
        data.closed_to_arrival ?? null,
        data.closed_to_departure ?? null,
        data.min_los ?? null,
        data.max_los ?? null,
        data.min_los !== undefined,
        data.max_los !== undefined,
      ]
    );
    return rows;
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'daily_rates.bulk_update',
    entity: 'daily_rate',
    hotelId,
    meta: {
      from: data.from,
      to: data.to,
      rate_plan_id: data.rate_plan_id,
      roomTypeIds: uniqueRtIds,
      fields: Object.keys(data),
      rowsUpdated: updated.length,
    },
  });

  return updated;
}
