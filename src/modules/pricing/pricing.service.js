import { query } from '../../database/db.js';
import { cache } from '../../common/cache.js';
import { AppError } from '../../common/errors.js';
import {
  diffDays,
  getHotelLocalDate,
  getStayDates,
  round2,
} from '../../common/dates.js';
import { getEligiblePromotions } from '../promotions/promotions.service.js';

function applyDeriveAdjustment(amount, deriveType, deriveValue) {
  if (deriveType === 'percent') {
    return round2(Math.max(0, amount * (1 + Number(deriveValue) / 100)));
  }
  if (deriveType === 'fixed') {
    return round2(Math.max(0, amount + Number(deriveValue)));
  }
  return round2(amount);
}

async function resolveRatePlanChain(executor, hotelId, ratePlanId) {
  const chain = [];
  const visited = new Set();
  let currentId = ratePlanId;

  while (currentId) {
    if (visited.has(currentId)) {
      throw new AppError(400, 'Derived rate plan loop detected');
    }
    visited.add(currentId);

    const { rows } = await executor.query(
      `SELECT rp.*, cp.name AS policy_name, cp.rules AS policy_rules
       FROM rate_plans rp
       LEFT JOIN cancellation_policies cp ON cp.id = rp.cancellation_policy_id
       WHERE rp.id = $1 AND rp.hotel_id = $2 AND rp.deleted_at IS NULL`,
      [currentId, hotelId]
    );
    if (rows.length === 0) {
      throw new AppError(404, 'Rate plan not found');
    }
    chain.push(rows[0]);
    currentId = rows[0].parent_rate_plan_id;
  }

  return chain;
}

function calcDiscount(promo, baseAmount) {
  if (promo.discount_type === 'percent') {
    return round2(Math.min(baseAmount, baseAmount * (promo.discount_value / 100)));
  }
  return round2(Math.min(baseAmount, promo.discount_value));
}

function selectPromotions(eligible, subtotal) {
  if (eligible.length === 0 || subtotal <= 0) {
    return { applied: [], totalDiscount: 0 };
  }

  const stackable = eligible.filter((p) => p.is_stackable);
  const nonStackable = eligible.filter((p) => !p.is_stackable);

  let bestSingle = null;
  let bestSingleAmount = 0;
  for (const promo of nonStackable) {
    const amount = calcDiscount(promo, subtotal);
    if (amount > bestSingleAmount) {
      bestSingle = promo;
      bestSingleAmount = amount;
    }
  }

  let stackAmount = 0;
  let remaining = subtotal;
  const stackedList = [];
  for (const promo of stackable) {
    const amount = calcDiscount(promo, remaining);
    if (amount > 0) {
      stackedList.push({ ...promo, amount });
      stackAmount = round2(stackAmount + amount);
      remaining = round2(remaining - amount);
    }
  }

  if (bestSingle && bestSingleAmount >= stackAmount) {
    return {
      applied: [{ ...bestSingle, amount: bestSingleAmount }],
      totalDiscount: bestSingleAmount,
    };
  }

  return { applied: stackedList, totalDiscount: stackAmount };
}

export async function calculateQuote(
  hotelId,
  {
    room_type_id,
    rate_plan_id,
    check_in,
    check_out,
    adults,
    children = 0,
    rooms = 1,
    promo_code = null,
    package_ids = [],
  },
  executor = { query },
  { ignorePastDate = false, ignoreAvailability = false } = {}
) {
  const { rows: hotelRows } = await executor.query(
    `SELECT id, timezone, currency_code, check_in_time, status
     FROM hotels
     WHERE id = $1 AND deleted_at IS NULL`,
    [hotelId]
  );
  const hotel = hotelRows[0];
  if (!hotel) throw new AppError(404, 'Hotel not found');

  const today = getHotelLocalDate(hotel.timezone);
  if (!ignorePastDate && check_in < today) {
    throw new AppError(400, 'check_in cannot be in the past in the hotel time zone');
  }

  const stayDates = getStayDates(check_in, check_out);
  const nights = stayDates.length;
  if (nights <= 0) {
    throw new AppError(400, 'check_out must be after check_in');
  }

  const { rows: rtRows } = await executor.query(
    `SELECT id, code, name, base_occupancy, max_adults, max_children, max_occupancy, is_active
     FROM room_types
     WHERE id = $1 AND hotel_id = $2 AND deleted_at IS NULL`,
    [room_type_id, hotelId]
  );
  const roomType = rtRows[0];
  if (!roomType || !roomType.is_active) {
    throw new AppError(404, 'Active room type not found for this hotel');
  }

  if (adults > roomType.max_adults || children > roomType.max_children || adults + children > roomType.max_occupancy) {
    throw new AppError(400, 'Guest count exceeds room type occupancy limits');
  }

  const chain = await resolveRatePlanChain(executor, hotelId, rate_plan_id);
  const ratePlan = chain[0];
  if (!ratePlan.is_active) {
    throw new AppError(400, 'Rate plan is not active');
  }

  const { rowCount: linkOk } = await executor.query(
    `SELECT 1 FROM rate_plan_room_types WHERE rate_plan_id = $1 AND room_type_id = $2`,
    [rate_plan_id, room_type_id]
  );
  if (linkOk === 0) {
    throw new AppError(400, 'Rate plan does not sell this room type');
  }

  const chainIds = chain.map((p) => p.id);
  const [ratesRes, invRes, taxRes, includedPkgsRes, selectedPkgsRes] = await Promise.all([
    executor.query(
      `SELECT rate_plan_id, stay_date::text AS stay_date,
              base_rate, extra_adult_rate, extra_child_rate,
              is_override, stop_sell, closed_to_arrival, closed_to_departure,
              min_los, max_los
       FROM daily_rates
       WHERE hotel_id = $1
         AND room_type_id = $2
         AND rate_plan_id = ANY($3::uuid[])
         AND stay_date >= $4::date
         AND stay_date < $5::date`,
      [hotelId, room_type_id, chainIds, check_in, check_out]
    ),
    executor.query(
      `SELECT stay_date::text AS stay_date,
              total_rooms, out_of_order, overbooking_allowance,
              sold, held, group_blocked, stop_sell,
              (total_rooms - out_of_order + overbooking_allowance
               - sold - held - group_blocked)::int AS available_to_sell
       FROM room_inventory
       WHERE hotel_id = $1
         AND room_type_id = $2
         AND stay_date >= $3::date
         AND stay_date < $4::date`,
      [hotelId, room_type_id, check_in, check_out]
    ),
    executor.query(
      `SELECT id, name, rate_percent, applies_to, min_amount, max_amount, is_inclusive,
              valid_from::text AS valid_from, valid_to::text AS valid_to
       FROM tax_rules
       WHERE hotel_id = $1
         AND applies_to IN ('room', 'all')
         AND valid_from < $3::date
         AND (valid_to IS NULL OR valid_to >= $2::date)
       ORDER BY name, min_amount NULLS FIRST`,
      [hotelId, check_in, check_out]
    ),
    executor.query(
      `SELECT pk.id, pk.code, pk.name, pk.price, pk.pricing_mode, prp.is_included
       FROM package_rate_plans prp
       JOIN packages pk ON pk.id = prp.package_id
       WHERE prp.rate_plan_id = $1 AND prp.is_included = TRUE AND pk.is_active = TRUE`,
      [rate_plan_id]
    ),
    package_ids.length > 0
      ? executor.query(
          `SELECT pk.id, pk.code, pk.name, pk.price, pk.pricing_mode,
                  COALESCE(prp.is_included, FALSE) AS is_included
           FROM packages pk
           LEFT JOIN package_rate_plans prp
             ON prp.package_id = pk.id AND prp.rate_plan_id = $3
           WHERE pk.hotel_id = $1
             AND pk.id = ANY($2::uuid[])
             AND pk.is_active = TRUE`,
          [hotelId, [...new Set(package_ids)], rate_plan_id]
        )
      : Promise.resolve({ rows: [] }),
  ]);

  if (package_ids.length > 0) {
    const uniquePkgIds = [...new Set(package_ids)];
    if (selectedPkgsRes.rows.length !== uniquePkgIds.length) {
      throw new AppError(400, 'One or more packages do not exist or are inactive for this hotel');
    }
  }

  const ratesByPlanAndDate = new Map();
  for (const r of ratesRes.rows) {
    ratesByPlanAndDate.set(`${r.rate_plan_id}:${r.stay_date}`, r);
  }
  const invByDate = new Map(invRes.rows.map((r) => [r.stay_date, r]));

  const restrictions = [];
  const advanceDays = diffDays(today, check_in);
  if (advanceDays < ratePlan.advance_purchase_days) {
    restrictions.push(`Requires booking at least ${ratePlan.advance_purchase_days} days in advance`);
  }
  if (ratePlan.valid_from && check_in < ratePlan.valid_from) {
    restrictions.push('Rate plan is not valid for check_in date');
  }
  if (ratePlan.valid_to && stayDates[stayDates.length - 1] > ratePlan.valid_to) {
    restrictions.push('Rate plan is not valid for all stay dates');
  }
  if (nights < ratePlan.min_los) {
    restrictions.push(`Minimum stay is ${ratePlan.min_los} night(s)`);
  }
  if (ratePlan.max_los !== null && nights > ratePlan.max_los) {
    restrictions.push(`Maximum stay is ${ratePlan.max_los} night(s)`);
  }

  const extraAdults = Math.max(0, adults - roomType.base_occupancy);
  const leftoverBase = Math.max(0, roomType.base_occupancy - adults);
  const extraChildren = Math.max(0, children - leftoverBase);

  const perNight = [];
  let roomSubtotal = 0;

  for (let i = 0; i < stayDates.length; i += 1) {
    const stayDate = stayDates[i];
    const inv = invByDate.get(stayDate);
    if (!ignoreAvailability) {
      if (!inv) {
        restrictions.push(`No inventory open on ${stayDate}`);
      } else {
        if (inv.stop_sell) restrictions.push(`Stop-sell active on ${stayDate}`);
        if (inv.available_to_sell < rooms) restrictions.push(`Insufficient inventory on ${stayDate}`);
      }
    }

    // Resolve daily rate: own row wins; otherwise walk parent chain and apply derivation formulas.
    let baseRate = null;
    let extraAdultRate = 0;
    let extraChildRate = 0;
    let ownRow = ratesByPlanAndDate.get(`${chain[0].id}:${stayDate}`);

    if (ownRow) {
      baseRate = Number(ownRow.base_rate);
      extraAdultRate = Number(ownRow.extra_adult_rate);
      extraChildRate = Number(ownRow.extra_child_rate);
    } else {
      let ancestorIndex = -1;
      for (let c = 1; c < chain.length; c += 1) {
        const candidate = ratesByPlanAndDate.get(`${chain[c].id}:${stayDate}`);
        if (candidate) {
          baseRate = Number(candidate.base_rate);
          extraAdultRate = Number(candidate.extra_adult_rate);
          extraChildRate = Number(candidate.extra_child_rate);
          ancestorIndex = c;
          break;
        }
      }
      if (ancestorIndex > 0) {
        for (let c = ancestorIndex - 1; c >= 0; c -= 1) {
          baseRate = applyDeriveAdjustment(baseRate, chain[c].derive_type, chain[c].derive_value);
          extraAdultRate = applyDeriveAdjustment(extraAdultRate, chain[c].derive_type, chain[c].derive_value);
          extraChildRate = applyDeriveAdjustment(extraChildRate, chain[c].derive_type, chain[c].derive_value);
        }
      }
    }

    if (baseRate === null) {
      restrictions.push(`No rate available on ${stayDate}`);
      continue;
    }

    const restrictionRow = ownRow ?? ratesByPlanAndDate.get(`${chain[chain.length - 1].id}:${stayDate}`);
    if (restrictionRow) {
      if (restrictionRow.stop_sell) restrictions.push(`Rate stop-sell on ${stayDate}`);
      if (i === 0 && restrictionRow.closed_to_arrival) restrictions.push(`Closed to arrival on ${stayDate}`);
      if (i === stayDates.length - 1 && restrictionRow.closed_to_departure) restrictions.push(`Closed to departure on ${stayDate}`);
      if (i === 0 && restrictionRow.min_los !== null && nights < restrictionRow.min_los) {
        restrictions.push(`Minimum stay on ${stayDate} is ${restrictionRow.min_los} night(s)`);
      }
      if (i === 0 && restrictionRow.max_los !== null && nights > restrictionRow.max_los) {
        restrictions.push(`Maximum stay on ${stayDate} is ${restrictionRow.max_los} night(s)`);
      }
    }

    const extrasPerRoom = round2(extraAdults * extraAdultRate + extraChildren * extraChildRate);
    const nightBase = round2(baseRate * rooms);
    const nightExtras = round2(extrasPerRoom * rooms);
    const nightTotal = round2(nightBase + nightExtras);

    roomSubtotal = round2(roomSubtotal + nightTotal);
    perNight.push({
      stay_date: stayDate,
      base_rate: nightBase,
      extras: nightExtras,
      gross: nightTotal,
      discount: 0,
      tax: 0,
      tax_exclusive: 0,
    });
  }

  // Merge included and selected optional packages without double charging.
  const packageMap = new Map();
  for (const pk of includedPkgsRes.rows) {
    packageMap.set(pk.id, { ...pk, charged: 0 });
  }
  for (const pk of selectedPkgsRes.rows) {
    if (pk.is_included) {
      packageMap.set(pk.id, { ...pk, charged: 0 });
    } else {
      const price = Number(pk.price);
      let charged = 0;
      if (pk.pricing_mode === 'per_stay') charged = round2(price * rooms);
      else if (pk.pricing_mode === 'per_night') charged = round2(price * nights * rooms);
      else if (pk.pricing_mode === 'per_person_per_night') {
        charged = round2(price * (adults + children) * nights * rooms);
      }
      packageMap.set(pk.id, { ...pk, charged });
    }
  }
  const packagesList = Array.from(packageMap.values());
  const packagesTotal = round2(packagesList.reduce((sum, p) => sum + p.charged, 0));

  const subtotal = round2(roomSubtotal + packagesTotal);

  const eligiblePromos = await getEligiblePromotions(
    hotelId,
    {
      bookingDate: today,
      checkIn: check_in,
      checkOut: check_out,
      nights,
      ratePlanId: rate_plan_id,
      roomTypeId: room_type_id,
      promoCode: promo_code,
    },
    executor
  );

  if (promo_code && !eligiblePromos.some((p) => p.code && p.code.toLowerCase() === promo_code.toLowerCase())) {
    throw new AppError(400, 'Promo code is invalid, expired, or not applicable to this stay');
  }

  const { applied: appliedPromotions, totalDiscount } = selectPromotions(eligiblePromos, roomSubtotal);

  // Allocate discount proportionally across nights; put rounding remainder on the last night.
  let remainingDiscount = totalDiscount;
  for (let i = 0; i < perNight.length; i += 1) {
    if (roomSubtotal <= 0 || totalDiscount <= 0) break;
    let share;
    if (i === perNight.length - 1) {
      share = round2(remainingDiscount);
    } else {
      share = round2((perNight[i].gross / roomSubtotal) * totalDiscount);
      remainingDiscount = round2(remainingDiscount - share);
    }
    perNight[i].discount = Math.min(perNight[i].gross, Math.max(0, share));
  }

  // Apply effective-dated tax rules per night using the nightly per-room tariff for slabs.
  const taxBreakdownMap = new Map();
  let totalTax = 0;
  let totalExclusiveTax = 0;

  for (const night of perNight) {
    const netNight = round2(Math.max(0, night.gross - night.discount));
    const perRoomTariff = round2(netNight / rooms);

    const matchingRules = taxRes.rows.filter((tr) => {
      if (tr.valid_from > night.stay_date) return false;
      if (tr.valid_to && tr.valid_to < night.stay_date) return false;
      const minA = tr.min_amount !== null ? Number(tr.min_amount) : 0;
      const maxA = tr.max_amount !== null ? Number(tr.max_amount) : Number.POSITIVE_INFINITY;
      return perRoomTariff >= minA && perRoomTariff <= maxA;
    });

    for (const rule of matchingRules) {
      const rate = Number(rule.rate_percent);
      const amount = rule.is_inclusive
        ? round2(netNight - netNight / (1 + rate / 100))
        : round2(netNight * (rate / 100));

      night.tax = round2(night.tax + amount);
      totalTax = round2(totalTax + amount);
      if (!rule.is_inclusive) {
        night.tax_exclusive = round2(night.tax_exclusive + amount);
        totalExclusiveTax = round2(totalExclusiveTax + amount);
      }

      const key = `${rule.id}`;
      const existingTax = taxBreakdownMap.get(key) ?? {
        tax_rule_id: rule.id,
        name: rule.name,
        rate_percent: rate,
        is_inclusive: rule.is_inclusive,
        amount: 0,
      };
      existingTax.amount = round2(existingTax.amount + amount);
      taxBreakdownMap.set(key, existingTax);
    }
  }

  const totalAmount = round2(Math.max(0, subtotal - totalDiscount + totalExclusiveTax));

  return {
    hotel_id: hotelId,
    room_type_id,
    rate_plan_id,
    check_in,
    check_out,
    nights,
    adults,
    children,
    rooms,
    currency_code: hotel.currency_code,
    per_night: perNight,
    packages: packagesList.map((p) => ({
      id: p.id,
      code: p.code,
      name: p.name,
      pricing_mode: p.pricing_mode,
      is_included: p.is_included,
      amount: p.charged,
    })),
    applied_promotions: appliedPromotions.map((p) => ({
      id: p.id,
      code: p.code,
      name: p.name,
      discount_type: p.discount_type,
      discount_value: p.discount_value,
      amount: p.amount,
    })),
    taxes: Array.from(taxBreakdownMap.values()),
    subtotal,
    discount_amount: totalDiscount,
    tax_amount: totalTax,
    tax_exclusive_amount: totalExclusiveTax,
    total_amount: totalAmount,
    cancellation_policy: ratePlan.cancellation_policy_id
      ? {
          id: ratePlan.cancellation_policy_id,
          name: ratePlan.policy_name,
          rules: ratePlan.policy_rules,
        }
      : null,
    is_sellable: restrictions.length === 0,
    restrictions: [...new Set(restrictions)],
  };
}

export async function searchAvailability(
  hotelId,
  { check_in, check_out, adults = 2, children = 0, rooms = 1, rate_plan_id }
) {
  const cacheKey = `hotel:${hotelId}:avail:${check_in}:${check_out}:${adults}:${children}:${rooms}:${rate_plan_id ?? 'all'}`;
  const cached = cache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const { rows: hotelRows } = await query(
    `SELECT id, timezone, currency_code FROM hotels WHERE id = $1 AND deleted_at IS NULL`,
    [hotelId]
  );
  const hotel = hotelRows[0];
  if (!hotel) throw new AppError(404, 'Hotel not found');

  const today = getHotelLocalDate(hotel.timezone);
  if (check_in < today) {
    throw new AppError(400, 'check_in cannot be in the past in the hotel time zone');
  }

  const nights = diffDays(check_in, check_out);
  const totalGuests = adults + children;

  const [invRes, ratesRes] = await Promise.all([
    query(
      `SELECT rt.id AS room_type_id, rt.code, rt.name, rt.base_occupancy,
              rt.max_adults, rt.max_children, rt.max_occupancy,
              COUNT(ri.stay_date)::int AS nights_present,
              MIN(ri.total_rooms - ri.out_of_order + ri.overbooking_allowance
                  - ri.sold - ri.held - ri.group_blocked)::int AS min_available,
              BOOL_OR(ri.stop_sell) AS any_stop_sell
       FROM room_types rt
       LEFT JOIN room_inventory ri
         ON ri.room_type_id = rt.id
        AND ri.hotel_id = $1
        AND ri.stay_date >= $2::date
        AND ri.stay_date < $3::date
       WHERE rt.hotel_id = $1
         AND rt.deleted_at IS NULL
         AND rt.is_active = TRUE
         AND rt.max_adults >= $4
         AND rt.max_children >= $5
         AND rt.max_occupancy >= $6
       GROUP BY rt.id
       ORDER BY rt.sort_order, rt.name`,
      [hotelId, check_in, check_out, adults, children, totalGuests]
    ),
    query(
      `SELECT rp.id AS rate_plan_id, rp.code AS rate_plan_code, rp.name AS rate_plan_name,
              rp.meal_plan, rp.is_refundable, rp.min_los, rp.max_los, rp.advance_purchase_days,
              rprt.room_type_id,
              COUNT(dr.stay_date)::int AS nights_priced,
              SUM(dr.base_rate)::numeric(12,2) AS base_total,
              BOOL_OR(dr.stop_sell) AS any_stop_sell,
              BOOL_OR(dr.stay_date = $2::date AND dr.closed_to_arrival) AS cta_violation,
              BOOL_OR(dr.stay_date = ($3::date - INTERVAL '1 day')::date AND dr.closed_to_departure) AS ctd_violation
       FROM rate_plans rp
       JOIN rate_plan_room_types rprt ON rprt.rate_plan_id = rp.id
       LEFT JOIN daily_rates dr
         ON dr.rate_plan_id = rp.id
        AND dr.room_type_id = rprt.room_type_id
        AND dr.stay_date >= $2::date
        AND dr.stay_date < $3::date
       WHERE rp.hotel_id = $1
         AND rp.deleted_at IS NULL
         AND rp.is_active = TRUE
         AND ($4::uuid IS NULL OR rp.id = $4::uuid)
       GROUP BY rp.id, rprt.room_type_id
       ORDER BY base_total ASC NULLS LAST`,
      [hotelId, check_in, check_out, rate_plan_id ?? null]
    ),
  ]);

  const plansByRoomType = new Map();
  const advanceDays = diffDays(today, check_in);
  for (const row of ratesRes.rows) {
    const reasons = [];
    if (row.nights_priced < nights) reasons.push('Missing daily rates for one or more nights');
    if (row.any_stop_sell) reasons.push('Rate stop-sell active');
    if (row.cta_violation) reasons.push('Closed to arrival');
    if (row.ctd_violation) reasons.push('Closed to departure');
    if (nights < row.min_los) reasons.push(`Minimum stay is ${row.min_los} night(s)`);
    if (row.max_los !== null && nights > row.max_los) reasons.push(`Maximum stay is ${row.max_los} night(s)`);
    if (advanceDays < row.advance_purchase_days) {
      reasons.push(`Requires ${row.advance_purchase_days} days advance purchase`);
    }

    const list = plansByRoomType.get(row.room_type_id) ?? [];
    list.push({
      rate_plan_id: row.rate_plan_id,
      code: row.rate_plan_code,
      name: row.rate_plan_name,
      meal_plan: row.meal_plan,
      is_refundable: row.is_refundable,
      base_total: row.base_total !== null ? Number(row.base_total) * rooms : null,
      is_sellable: reasons.length === 0,
      restrictions: reasons,
    });
    plansByRoomType.set(row.room_type_id, list);
  }

  const results = invRes.rows.map((rt) => {
    const reasons = [];
    if (rt.nights_present < nights) reasons.push('Inventory not open for all nights');
    if (rt.any_stop_sell) reasons.push('Stop-sell active');
    const minAvailable = rt.min_available ?? 0;
    if (minAvailable < rooms) reasons.push('Insufficient rooms available');

    const ratePlans = (plansByRoomType.get(rt.room_type_id) ?? []).map((rp) => ({
      ...rp,
      is_sellable: reasons.length === 0 && rp.is_sellable,
      restrictions: [...reasons, ...rp.restrictions],
    }));

    const sellableTotals = ratePlans
      .filter((rp) => rp.is_sellable && rp.base_total !== null)
      .map((rp) => rp.base_total);

    return {
      room_type_id: rt.room_type_id,
      code: rt.code,
      name: rt.name,
      available_rooms: Math.max(0, minAvailable),
      lowest_base_total: sellableTotals.length > 0 ? Math.min(...sellableTotals) : null,
      is_sellable: reasons.length === 0 && sellableTotals.length > 0,
      restrictions: reasons,
      rate_plans: ratePlans,
    };
  });

  const payload = {
    hotel_id: hotelId,
    currency_code: hotel.currency_code,
    check_in,
    check_out,
    nights,
    adults,
    children,
    rooms,
    data: results,
  };

  cache.set(cacheKey, payload, 45_000);
  return payload;
}
