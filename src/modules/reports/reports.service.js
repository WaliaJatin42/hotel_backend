import crypto from 'node:crypto';
import { query, tx } from '../../database/db.js';
import { cache } from '../../common/cache.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';
import { addDays, diffDays, getHotelLocalDate, round2 } from '../../common/dates.js';
import { loadUserPermissions } from '../../common/permissions.js';
import { getAccessibleHotelIds } from '../../common/hotel-access.js';
import { computeKpis, KPI_DEFINITIONS } from './kpis.js';

const MAX_DATE_RANGE_DAYS = 366;
const STATEMENT_TIMEOUT_MS = 15_000;

async function ensureHotel(executor, hotelId) {
  const { rows } = await executor.query(
    `SELECT id, code, name, currency_code, timezone FROM hotels WHERE id = $1 AND deleted_at IS NULL`,
    [hotelId]
  );
  if (rows.length === 0) throw new AppError(404, 'Hotel not found');
  return rows[0];
}

function assertDateRange(from, to) {
  const days = diffDays(from, to);
  if (days < 0) throw new AppError(400, 'to must be >= from');
  if (days > MAX_DATE_RANGE_DAYS) {
    throw new AppError(400, `Date range cannot exceed ${MAX_DATE_RANGE_DAYS} days`);
  }
}

async function assertHotelPermission(actor, hotelId, permissionKey) {
  if (actor.isSuperAdmin) return;
  const perms = await loadUserPermissions(actor.id);
  const hotelSet = perms.byHotel.get(hotelId);
  if (!perms.global.has(permissionKey) && !hotelSet?.has(permissionKey)) {
    throw new AppError(403, `Missing required permission: ${permissionKey}`);
  }
}

// ==================== DAILY STATS BUILDER (idempotent upsert) ====================

export async function buildDailyStats(hotelId, businessDate) {
  const hotel = await ensureHotel({ query }, hotelId);

  return tx(async (client) => {
    // 1. Inventory totals for businessDate
    const { rows: invRows } = await client.query(
      `SELECT COALESCE(SUM(total_rooms), 0)::int AS rooms_total,
              COALESCE(SUM(out_of_order), 0)::int AS rooms_out_of_order,
              COALESCE(SUM(sold), 0)::int AS rooms_sold
       FROM room_inventory
       WHERE hotel_id = $1 AND stay_date = $2::date`,
      [hotelId, businessDate]
    );
    const inv = invRows[0];

    // 2. Department revenue & tax from folio ledger
    const { rows: deptRows } = await client.query(
      `SELECT cc.category AS department,
              COALESCE(SUM(CASE WHEN ft.txn_type = 'charge' THEN ft.amount ELSE 0 END), 0)::numeric(14,2) AS amount,
              COALESCE(SUM(CASE WHEN ft.txn_type = 'tax' THEN ft.amount ELSE 0 END), 0)::numeric(14,2) AS tax
       FROM folio_transactions ft
       JOIN charge_codes cc ON cc.id = ft.charge_code_id
       WHERE ft.hotel_id = $1 AND ft.business_date = $2::date
         AND ft.txn_type IN ('charge','tax')
       GROUP BY cc.category`,
      [hotelId, businessDate]
    );

    const { rows: payRows } = await client.query(
      `SELECT COALESCE(SUM(-ft.amount), 0)::numeric(14,2) AS payments_total
       FROM folio_transactions ft
       WHERE ft.hotel_id = $1 AND ft.business_date = $2::date AND ft.txn_type = 'payment'`,
      [hotelId, businessDate]
    );
    const paymentsTotal = Number(payRows[0].payments_total);

    let roomRevenue = 0;
    let fnbRevenue = 0;
    let otherRevenue = 0;
    let taxTotal = 0;
    for (const d of deptRows) {
      const amt = Number(d.amount);
      taxTotal = round2(taxTotal + Number(d.tax));
      if (d.department === 'room') roomRevenue = round2(roomRevenue + amt);
      else if (['food', 'beverage', 'minibar'].includes(d.department)) fnbRevenue = round2(fnbRevenue + amt);
      else if (!['tax', 'payment', 'adjustment'].includes(d.department)) otherRevenue = round2(otherRevenue + amt);
    }

    // 3. Operational counts
    const { rows: opsRows } = await client.query(
      `SELECT
         (SELECT count(*)::int FROM stays WHERE hotel_id = $1 AND actual_check_in::date = $2::date) AS arrivals,
         (SELECT count(*)::int FROM stays WHERE hotel_id = $1 AND actual_check_out::date = $2::date) AS departures,
         (SELECT count(*)::int FROM stays WHERE hotel_id = $1 AND status = 'in_house') AS guests_in_house,
         (SELECT count(*)::int FROM reservations WHERE hotel_id = $1 AND status = 'no_show' AND updated_at::date = $2::date) AS no_shows,
         (SELECT count(*)::int FROM reservations WHERE hotel_id = $1 AND status = 'cancelled' AND updated_at::date = $2::date) AS cancellations`,
      [hotelId, businessDate]
    );
    const ops = opsRows[0];

    await client.query(
      `INSERT INTO daily_hotel_stats (
         hotel_id, business_date, currency_code,
         rooms_total, rooms_out_of_order, rooms_sold, rooms_complimentary,
         room_revenue, fnb_revenue, other_revenue, tax_total, payments_total,
         arrivals, departures, no_shows, cancellations, guests_in_house, built_at
       )
       VALUES ($1,$2::date,$3,$4,$5,$6,0,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,NOW())
       ON CONFLICT (hotel_id, business_date) DO UPDATE SET
         currency_code = EXCLUDED.currency_code,
         rooms_total = EXCLUDED.rooms_total,
         rooms_out_of_order = EXCLUDED.rooms_out_of_order,
         rooms_sold = EXCLUDED.rooms_sold,
         room_revenue = EXCLUDED.room_revenue,
         fnb_revenue = EXCLUDED.fnb_revenue,
         other_revenue = EXCLUDED.other_revenue,
         tax_total = EXCLUDED.tax_total,
         payments_total = EXCLUDED.payments_total,
         arrivals = EXCLUDED.arrivals,
         departures = EXCLUDED.departures,
         no_shows = EXCLUDED.no_shows,
         cancellations = EXCLUDED.cancellations,
         guests_in_house = EXCLUDED.guests_in_house,
         built_at = NOW()`,
      [
        hotelId,
        businessDate,
        hotel.currency_code,
        inv.rooms_total,
        inv.rooms_out_of_order,
        inv.rooms_sold,
        roomRevenue,
        fnbRevenue,
        otherRevenue,
        taxTotal,
        paymentsTotal,
        ops.arrivals,
        ops.departures,
        ops.no_shows,
        ops.cancellations,
        ops.guests_in_house,
      ]
    );

    // 4. Daily department revenue
    await client.query(
      `DELETE FROM daily_department_revenue WHERE hotel_id = $1 AND business_date = $2::date`,
      [hotelId, businessDate]
    );
    for (const d of deptRows) {
      await client.query(
        `INSERT INTO daily_department_revenue (hotel_id, business_date, department, amount, tax)
         VALUES ($1,$2::date,$3,$4,$5)
         ON CONFLICT (hotel_id, business_date, department) DO UPDATE SET
           amount = EXCLUDED.amount, tax = EXCLUDED.tax`,
        [hotelId, businessDate, d.department, Number(d.amount), Number(d.tax)]
      );
    }

    // 5. Daily room type stats
    await client.query(
      `INSERT INTO daily_room_type_stats (hotel_id, business_date, room_type_id, rooms_available, rooms_sold, room_revenue)
       SELECT ri.hotel_id, ri.stay_date, ri.room_type_id,
              GREATEST(0, ri.total_rooms - ri.out_of_order)::int AS rooms_available,
              ri.sold::int AS rooms_sold,
              COALESCE(rev.room_rev, 0)::numeric(14,2) AS room_revenue
       FROM room_inventory ri
       LEFT JOIN (
         SELECT rr.room_type_id, SUM(rn.base_rate + rn.extras - rn.discount) AS room_rev
         FROM reservation_nights rn
         JOIN reservation_rooms rr ON rr.id = rn.reservation_room_id
         JOIN reservations r ON r.id = rr.reservation_id
         WHERE r.hotel_id = $1 AND rn.stay_date = $2::date
           AND r.status IN ('confirmed','checked_in','checked_out')
         GROUP BY rr.room_type_id
       ) rev ON rev.room_type_id = ri.room_type_id
       WHERE ri.hotel_id = $1 AND ri.stay_date = $2::date
       ON CONFLICT (hotel_id, business_date, room_type_id) DO UPDATE SET
         rooms_available = EXCLUDED.rooms_available,
         rooms_sold = EXCLUDED.rooms_sold,
         room_revenue = EXCLUDED.room_revenue`,
      [hotelId, businessDate]
    );

    // 6. Daily source stats
    await client.query(
      `DELETE FROM daily_source_stats WHERE hotel_id = $1 AND business_date = $2::date`,
      [hotelId, businessDate]
    );
    await client.query(
      `INSERT INTO daily_source_stats (hotel_id, business_date, source, channel_code, rooms_sold, room_revenue, commission)
       SELECT r.hotel_id, rn.stay_date, r.source, '',
              count(*)::int AS rooms_sold,
              COALESCE(SUM(rn.base_rate + rn.extras - rn.discount), 0)::numeric(14,2) AS room_revenue,
              0::numeric(14,2) AS commission
       FROM reservation_nights rn
       JOIN reservation_rooms rr ON rr.id = rn.reservation_room_id
       JOIN reservations r ON r.id = rr.reservation_id
       WHERE r.hotel_id = $1 AND rn.stay_date = $2::date
         AND r.status IN ('confirmed','checked_in','checked_out')
       GROUP BY r.hotel_id, rn.stay_date, r.source`,
      [hotelId, businessDate]
    );

    return {
      hotel_id: hotelId,
      business_date: businessDate,
      currency_code: hotel.currency_code,
      ...computeKpis({
        rooms_total: inv.rooms_total,
        rooms_out_of_order: inv.rooms_out_of_order,
        rooms_sold: inv.rooms_sold,
        room_revenue: roomRevenue,
        fnb_revenue: fnbRevenue,
        other_revenue: otherRevenue,
      }),
      tax_total: taxTotal,
      payments_total: paymentsTotal,
    };
  });
}

export async function rebuildStatsRange(hotelId, from, to, actor) {
  assertDateRange(from, to);
  const results = [];
  let cursor = from;
  while (cursor <= to) {
    results.push(await buildDailyStats(hotelId, cursor));
    cursor = addDays(cursor, 1);
  }
  await writeAuditLog({
    actorId: actor.id,
    action: 'stats.rebuild',
    entity: 'hotel',
    entityId: hotelId,
    hotelId,
    meta: { from, to, days: results.length },
  });
  return { days_rebuilt: results.length, from, to };
}

// ==================== EXCHANGE RATES ====================

export async function listExchangeRates({ from, to, currency } = {}) {
  const conditions = [];
  const params = [];
  if (from) {
    params.push(from);
    conditions.push(`rate_date >= $${params.length}::date`);
  }
  if (to) {
    params.push(to);
    conditions.push(`rate_date <= $${params.length}::date`);
  }
  if (currency) {
    params.push(currency);
    conditions.push(`(from_currency = $${params.length} OR to_currency = $${params.length})`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const { rows } = await query(
    `SELECT rate_date::text AS rate_date, from_currency, to_currency, rate, source
     FROM exchange_rates ${where}
     ORDER BY rate_date DESC, from_currency, to_currency LIMIT 200`,
    params
  );
  return rows;
}

export async function upsertExchangeRate(data, actor) {
  const { rows } = await query(
    `INSERT INTO exchange_rates (rate_date, from_currency, to_currency, rate, source)
     VALUES ($1::date, $2, $3, $4, $5)
     ON CONFLICT (rate_date, from_currency, to_currency) DO UPDATE SET
       rate = EXCLUDED.rate, source = EXCLUDED.source
     RETURNING rate_date::text AS rate_date, from_currency, to_currency, rate, source`,
    [data.rate_date, data.from_currency, data.to_currency, data.rate, data.source ?? null]
  );
  await writeAuditLog({
    actorId: actor.id,
    action: 'exchange_rate.upsert',
    entity: 'exchange_rate',
    entityId: `${data.rate_date}:${data.from_currency}:${data.to_currency}`,
    meta: { rate: data.rate },
  });
  return rows[0];
}

async function getConversionRate(client, fromCurrency, toCurrency, rateDate) {
  if (fromCurrency === toCurrency) return { rate: 1, rate_date: rateDate };
  const { rows } = await client.query(
    `SELECT rate, rate_date::text AS rate_date
     FROM exchange_rates
     WHERE from_currency = $1 AND to_currency = $2 AND rate_date <= $3::date
     ORDER BY rate_date DESC LIMIT 1`,
    [fromCurrency, toCurrency, rateDate]
  );
  if (rows[0]) return { rate: Number(rows[0].rate), rate_date: rows[0].rate_date };
  throw new AppError(400, `Missing exchange rate from ${fromCurrency} to ${toCurrency} on/before ${rateDate}`);
}

// ==================== REPORT REGISTRY ====================

const REPORT_REGISTRY = {
  daily_flash: {
    name: 'Daily Flash Report',
    permission: 'report.read',
    columns: ['business_date', 'rooms_total', 'rooms_out_of_order', 'rooms_available', 'rooms_sold', 'occupancy_pct', 'room_revenue', 'fnb_revenue', 'other_revenue', 'total_revenue', 'adr', 'revpar', 'trevpar', 'arrivals', 'departures', 'no_shows', 'cancellations'],
    async run(client, hotelId, { from, to }) {
      const { rows } = await client.query(
        `SELECT business_date::text AS business_date, rooms_total, rooms_out_of_order, rooms_sold,
                room_revenue, fnb_revenue, other_revenue, tax_total, payments_total,
                arrivals, departures, no_shows, cancellations, guests_in_house
         FROM daily_hotel_stats
         WHERE hotel_id = $1 AND business_date BETWEEN $2::date AND $3::date
         ORDER BY business_date ASC`,
        [hotelId, from, to]
      );
      return rows.map((r) => ({
        business_date: r.business_date,
        rooms_total: r.rooms_total,
        rooms_out_of_order: r.rooms_out_of_order,
        ...computeKpis(r),
        arrivals: r.arrivals,
        departures: r.departures,
        no_shows: r.no_shows,
        cancellations: r.cancellations,
      }));
    },
  },
  revenue_by_department: {
    name: 'Revenue by Department',
    permission: 'report.read_financial',
    columns: ['business_date', 'department', 'amount', 'tax'],
    async run(client, hotelId, { from, to }) {
      const { rows } = await client.query(
        `SELECT business_date::text AS business_date, department, amount, tax
         FROM daily_department_revenue
         WHERE hotel_id = $1 AND business_date BETWEEN $2::date AND $3::date
         ORDER BY business_date ASC, department ASC`,
        [hotelId, from, to]
      );
      return rows;
    },
  },
  occupancy_by_room_type: {
    name: 'Occupancy and ADR by Room Type',
    permission: 'report.read',
    columns: ['room_type_id', 'code', 'name', 'rooms_available', 'rooms_sold', 'occupancy_pct', 'room_revenue', 'adr', 'revpar'],
    async run(client, hotelId, { from, to }) {
      const { rows } = await client.query(
        `SELECT rt.id AS room_type_id, rt.code, rt.name,
                SUM(s.rooms_available)::int AS rooms_available,
                SUM(s.rooms_sold)::int AS rooms_sold,
                SUM(s.room_revenue)::numeric(14,2) AS room_revenue
         FROM daily_room_type_stats s
         JOIN room_types rt ON rt.id = s.room_type_id
         WHERE s.hotel_id = $1 AND s.business_date BETWEEN $2::date AND $3::date
         GROUP BY rt.id, rt.code, rt.name
         ORDER BY rt.code`,
        [hotelId, from, to]
      );
      return rows.map((r) => {
        const k = computeKpis({ rooms_total: r.rooms_available, rooms_sold: r.rooms_sold, room_revenue: r.room_revenue });
        return {
          room_type_id: r.room_type_id,
          code: r.code,
          name: r.name,
          rooms_available: k.rooms_available,
          rooms_sold: k.rooms_sold,
          occupancy_pct: k.occupancy_pct,
          room_revenue: k.room_revenue,
          adr: k.adr,
          revpar: k.revpar,
        };
      });
    },
  },
  source_mix: {
    name: 'Source & Channel Mix',
    permission: 'report.read_financial',
    columns: ['source', 'rooms_sold', 'room_revenue', 'commission'],
    async run(client, hotelId, { from, to }) {
      const { rows } = await client.query(
        `SELECT source,
                SUM(rooms_sold)::int AS rooms_sold,
                SUM(room_revenue)::numeric(14,2) AS room_revenue,
                SUM(commission)::numeric(14,2) AS commission
         FROM daily_source_stats
         WHERE hotel_id = $1 AND business_date BETWEEN $2::date AND $3::date
         GROUP BY source ORDER BY room_revenue DESC`,
        [hotelId, from, to]
      );
      return rows;
    },
  },
  payment_summary: {
    name: 'Payments Summary by Method',
    permission: 'report.read_financial',
    columns: ['method', 'txn_count', 'total_amount'],
    async run(client, hotelId, { from, to }) {
      const { rows } = await client.query(
        `SELECT method, count(*)::int AS txn_count, SUM(amount)::numeric(14,2) AS total_amount
         FROM payments
         WHERE hotel_id = $1
           AND status IN ('captured','partially_refunded','refunded')
           AND created_at::date BETWEEN $2::date AND $3::date
         GROUP BY method ORDER BY total_amount DESC`,
        [hotelId, from, to]
      );
      return rows;
    },
  },
  on_the_books: {
    name: 'On-The-Books Forecast',
    permission: 'report.read',
    columns: ['stay_date', 'rooms_total', 'rooms_out_of_order', 'rooms_available', 'rooms_sold', 'occupancy_pct'],
    async run(client, hotelId, { from, to }) {
      const { rows } = await client.query(
        `SELECT stay_date::text AS stay_date,
                SUM(total_rooms)::int AS rooms_total,
                SUM(out_of_order)::int AS rooms_out_of_order,
                SUM(sold)::int AS rooms_sold
         FROM room_inventory
         WHERE hotel_id = $1 AND stay_date BETWEEN $2::date AND $3::date
         GROUP BY stay_date ORDER BY stay_date ASC`,
        [hotelId, from, to]
      );
      return rows.map((r) => {
        const k = computeKpis(r);
        return {
          stay_date: r.stay_date,
          rooms_total: r.rooms_total,
          rooms_out_of_order: r.rooms_out_of_order,
          rooms_available: k.rooms_available,
          rooms_sold: k.rooms_sold,
          occupancy_pct: k.occupancy_pct,
        };
      });
    },
  },
  maintenance_costs: {
    name: 'Maintenance Costs by Category',
    permission: 'report.read_financial',
    columns: ['category', 'work_order_count', 'cost_labour', 'cost_parts', 'cost_vendor', 'total_cost'],
    async run(client, hotelId, { from, to }) {
      const { rows } = await client.query(
        `SELECT category, count(*)::int AS work_order_count,
                SUM(cost_labour)::numeric(14,2) AS cost_labour,
                SUM(cost_parts)::numeric(14,2) AS cost_parts,
                SUM(cost_vendor)::numeric(14,2) AS cost_vendor,
                SUM(cost_labour + cost_parts + cost_vendor)::numeric(14,2) AS total_cost
         FROM work_orders
         WHERE hotel_id = $1 AND created_at::date BETWEEN $2::date AND $3::date
         GROUP BY category ORDER BY total_cost DESC`,
        [hotelId, from, to]
      );
      return rows;
    },
  },
  fnb_sales: {
    name: 'F&B Sales by Outlet',
    permission: 'report.read_financial',
    columns: ['outlet_name', 'orders_count', 'subtotal', 'discount_amount', 'tax_amount', 'total'],
    async run(client, hotelId, { from, to }) {
      const { rows } = await client.query(
        `SELECT o.name AS outlet_name, count(po.id)::int AS orders_count,
                COALESCE(SUM(po.subtotal), 0)::numeric(14,2) AS subtotal,
                COALESCE(SUM(po.discount_amount), 0)::numeric(14,2) AS discount_amount,
                COALESCE(SUM(po.tax_amount), 0)::numeric(14,2) AS tax_amount,
                COALESCE(SUM(po.total), 0)::numeric(14,2) AS total
         FROM pos_orders po
         JOIN outlets o ON o.id = po.outlet_id
         WHERE po.hotel_id = $1
           AND po.business_date BETWEEN $2::date AND $3::date
           AND po.status IN ('paid','posted_to_room')
         GROUP BY o.name ORDER BY total DESC`,
        [hotelId, from, to]
      );
      return rows;
    },
  },
  housekeeping_productivity: {
    name: 'Housekeeping Productivity',
    permission: 'report.read',
    columns: ['assigned_to', 'tasks_completed', 'total_points'],
    async run(client, hotelId, { from, to }) {
      const { rows } = await client.query(
        `SELECT assigned_to,
                count(*)::int AS tasks_completed,
                COALESCE(SUM(workload_points), 0)::int AS total_points
         FROM hk_tasks
         WHERE hotel_id = $1
           AND scheduled_for BETWEEN $2::date AND $3::date
           AND status IN ('completed','inspected')
         GROUP BY assigned_to ORDER BY total_points DESC`,
        [hotelId, from, to]
      );
      return rows;
    },
  },
  stock_valuation: {
    name: 'Stock Valuation by Store',
    permission: 'report.read_financial',
    columns: ['store_name', 'item_count', 'total_value'],
    async run(client, hotelId) {
      const { rows } = await client.query(
        `SELECT s.name AS store_name, count(*)::int AS item_count,
                COALESCE(SUM(sl.quantity * sl.avg_cost), 0)::numeric(14,2) AS total_value
         FROM stock_levels sl
         JOIN stores s ON s.id = sl.store_id
         WHERE s.hotel_id = $1
         GROUP BY s.name ORDER BY s.name`,
        [hotelId]
      );
      return rows;
    },
  },
};

export async function listAvailableReports(actor) {
  const perms = actor.isSuperAdmin ? null : await loadUserPermissions(actor.id);
  const canSee = (perm) => {
    if (actor.isSuperAdmin) return true;
    if (perms.global.has(perm)) return true;
    for (const set of perms.byHotel.values()) {
      if (set.has(perm)) return true;
    }
    return false;
  };
  return Object.entries(REPORT_REGISTRY)
    .filter(([, def]) => canSee(def.permission))
    .map(([key, def]) => ({ key, name: def.name, permission: def.permission, columns: def.columns }));
}

export async function runReport(hotelId, key, params, actor) {
  const def = REPORT_REGISTRY[key];
  if (!def) throw new AppError(404, `Unknown report key: ${key}`);
  assertDateRange(params.from, params.to);
  await assertHotelPermission(actor, hotelId, def.permission);
  const hotel = await ensureHotel({ query }, hotelId);

  const rows = await tx(async (client) => {
    await client.query(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
    return def.run(client, hotelId, params);
  });

  return {
    key,
    name: def.name,
    hotel_id: hotelId,
    currency: hotel.currency_code,
    date_range: { from: params.from, to: params.to },
    kpi_definitions: KPI_DEFINITIONS,
    columns: def.columns,
    rows,
  };
}

export async function runGroupComparison(key, { from, to, currency, rate_date }, actor) {
  if (key !== 'daily_flash' && key !== 'group_comparison') {
    throw new AppError(400, 'Group comparison currently supports daily_flash or group_comparison');
  }
  assertDateRange(from, to);

  const access = await getAccessibleHotelIds(actor, 'report.read_financial');
  const rateDate = rate_date ?? to;

  return tx(async (client) => {
    await client.query(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
    const hotelParams = [];
    let filter = 'WHERE h.deleted_at IS NULL';
    if (!access.all) {
      const ids = access.hotelIds ?? [];
      if (ids.length === 0) {
        return { key, currency, date_range: { from, to }, rate_date: rateDate, kpi_definitions: KPI_DEFINITIONS, hotels: [], totals: computeKpis({}) };
      }
      hotelParams.push(ids);
      filter += ` AND h.id = ANY($1::uuid[])`;
    }

    const { rows: statsRows } = await client.query(
      `SELECT h.id AS hotel_id, h.code, h.name, h.currency_code,
              COALESCE(SUM(s.rooms_total), 0)::int AS rooms_total,
              COALESCE(SUM(s.rooms_out_of_order), 0)::int AS rooms_out_of_order,
              COALESCE(SUM(s.rooms_sold), 0)::int AS rooms_sold,
              COALESCE(SUM(s.room_revenue), 0)::numeric(14,2) AS room_revenue,
              COALESCE(SUM(s.fnb_revenue), 0)::numeric(14,2) AS fnb_revenue,
              COALESCE(SUM(s.other_revenue), 0)::numeric(14,2) AS other_revenue
       FROM hotels h
       LEFT JOIN daily_hotel_stats s
         ON s.hotel_id = h.id AND s.business_date BETWEEN $${hotelParams.length + 1}::date AND $${hotelParams.length + 2}::date
       ${filter}
       GROUP BY h.id, h.code, h.name, h.currency_code
       ORDER BY h.name`,
      [...hotelParams, from, to]
    );

    const hotelsOut = [];
    const totalAcc = { rooms_total: 0, rooms_out_of_order: 0, rooms_sold: 0, room_revenue: 0, fnb_revenue: 0, other_revenue: 0 };

    for (const row of statsRows) {
      const conv = await getConversionRate(client, row.currency_code, currency, rateDate);
      const converted = {
        rooms_total: row.rooms_total,
        rooms_out_of_order: row.rooms_out_of_order,
        rooms_sold: row.rooms_sold,
        room_revenue: round2(Number(row.room_revenue) * conv.rate),
        fnb_revenue: round2(Number(row.fnb_revenue) * conv.rate),
        other_revenue: round2(Number(row.other_revenue) * conv.rate),
      };
      totalAcc.rooms_total += converted.rooms_total;
      totalAcc.rooms_out_of_order += converted.rooms_out_of_order;
      totalAcc.rooms_sold += converted.rooms_sold;
      totalAcc.room_revenue = round2(totalAcc.room_revenue + converted.room_revenue);
      totalAcc.fnb_revenue = round2(totalAcc.fnb_revenue + converted.fnb_revenue);
      totalAcc.other_revenue = round2(totalAcc.other_revenue + converted.other_revenue);

      hotelsOut.push({
        hotel_id: row.hotel_id,
        code: row.code,
        name: row.name,
        source_currency: row.currency_code,
        exchange_rate: conv.rate,
        rate_date_used: conv.rate_date,
        ...computeKpis(converted),
      });
    }

    return {
      key,
      currency,
      date_range: { from, to },
      rate_date: rateDate,
      kpi_definitions: KPI_DEFINITIONS,
      hotels: hotelsOut,
      totals: computeKpis(totalAcc),
    };
  });
}

// ==================== LIVE DASHBOARD (45s cache, provisional) ====================

export async function getDashboard(hotelId, date) {
  const hotel = await ensureHotel({ query }, hotelId);
  const targetDate = date ?? getHotelLocalDate(hotel.timezone);
  const cacheKey = `hotel:${hotelId}:dashboard:${targetDate}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const [{ rows: inv }, { rows: ops }, { rows: alerts }] = await Promise.all([
    query(
      `SELECT COALESCE(SUM(total_rooms), 0)::int AS rooms_total,
              COALESCE(SUM(out_of_order), 0)::int AS rooms_out_of_order,
              COALESCE(SUM(sold), 0)::int AS rooms_sold
       FROM room_inventory WHERE hotel_id = $1 AND stay_date = $2::date`,
      [hotelId, targetDate]
    ),
    query(
      `SELECT
         (SELECT count(*)::int FROM reservation_rooms WHERE hotel_id = $1 AND check_in = $2::date AND status = 'confirmed') AS arrivals_pending,
         (SELECT count(*)::int FROM stays WHERE hotel_id = $1 AND status = 'in_house') AS in_house,
         (SELECT count(*)::int FROM stays WHERE hotel_id = $1 AND expected_check_out = $2::date AND status = 'in_house') AS departures_due`,
      [hotelId, targetDate]
    ),
    query(
      `SELECT
         (SELECT count(*)::int FROM work_orders WHERE hotel_id = $1 AND status IN ('open','assigned','in_progress','on_hold')) AS open_work_orders,
         (SELECT count(*)::int FROM stock_levels sl JOIN stores s ON s.id = sl.store_id WHERE s.hotel_id = $1 AND sl.reorder_level > 0 AND sl.quantity <= sl.reorder_level) AS low_stock_items`,
      [hotelId]
    ),
  ]);

  const payload = {
    hotel_id: hotelId,
    date: targetDate,
    currency: hotel.currency_code,
    provisional: true,
    kpi_definitions: KPI_DEFINITIONS,
    kpis: computeKpis(inv[0]),
    operations: ops[0],
    alerts: alerts[0],
  };
  cache.set(cacheKey, payload, 45_000);
  return payload;
}

// ==================== EXPORTS & SAVED REPORTS ====================

function csvCell(value) {
  const s = value === null || value === undefined ? '' : String(value);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function buildCsv(columns, rows) {
  const header = columns.map(csvCell).join(',');
  const lines = rows.map((r) => columns.map((c) => csvCell(r[c])).join(','));
  return [header, ...lines].join('\n');
}

export async function exportReport(hotelId, key, params, actor) {
  const report = await runReport(hotelId, key, params, actor);
  const csv = buildCsv(report.columns, report.rows);
  const fileKey = `exports/${hotelId}/${key}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.csv`;

  const { rows } = await query(
    `INSERT INTO report_runs (report_key, params, requested_by, status, row_count, file_key, finished_at)
     VALUES ($1,$2::jsonb,$3,'completed',$4,$5,NOW())
     RETURNING id, saved_report_id, report_key, params, requested_by, status, row_count, file_key, error, created_at, finished_at`,
    [key, JSON.stringify({ hotel_id: hotelId, ...params }), actor.id, report.rows.length, fileKey]
  );

  await writeAuditLog({
    actorId: actor.id,
    action: 'report.export',
    entity: 'report_run',
    entityId: rows[0].id,
    hotelId,
    meta: { key, row_count: report.rows.length },
  });

  return { run: rows[0], csv_preview_bytes: Buffer.byteLength(csv, 'utf8') };
}

export async function getReportRun(id, actor) {
  const { rows } = await query(
    `SELECT id, saved_report_id, report_key, params, requested_by, status, row_count, file_key, error, created_at, finished_at
     FROM report_runs WHERE id = $1`,
    [id]
  );
  const run = rows[0];
  if (!run) throw new AppError(404, 'Report run not found');
  if (!actor.isSuperAdmin && run.requested_by !== actor.id) {
    const perms = await loadUserPermissions(actor.id);
    if (!perms.global.has('report.export')) {
      throw new AppError(403, 'Forbidden');
    }
  }
  return run;
}

export async function listSavedReports(actor) {
  const { rows } = await query(
    `SELECT id, owner_id, report_key, name, params, schedule_cron, timezone, format, recipients, is_active, created_at
     FROM saved_reports
     WHERE ($1::boolean = TRUE OR owner_id = $2)
     ORDER BY created_at DESC`,
    [actor.isSuperAdmin, actor.id]
  );
  return rows;
}

export async function createSavedReport(data, actor) {
  if (!REPORT_REGISTRY[data.report_key]) {
    throw new AppError(400, `Unknown report key: ${data.report_key}`);
  }
  const { rows } = await query(
    `INSERT INTO saved_reports (
       owner_id, report_key, name, params, schedule_cron, timezone, format, recipients, is_active
     )
     VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8::jsonb,$9)
     RETURNING id, owner_id, report_key, name, params, schedule_cron, timezone, format, recipients, is_active, created_at`,
    [
      actor.id,
      data.report_key,
      data.name,
      JSON.stringify(data.params),
      data.schedule_cron ?? null,
      data.timezone ?? null,
      data.format,
      JSON.stringify(data.recipients),
      data.is_active,
    ]
  );
  await writeAuditLog({
    actorId: actor.id,
    action: 'saved_report.create',
    entity: 'saved_report',
    entityId: rows[0].id,
    meta: { report_key: data.report_key },
  });
  return rows[0];
}

export async function updateSavedReport(id, data, actor) {
  const { rows: existingRows } = await query(
    `SELECT id, owner_id, report_key, name, params, schedule_cron, timezone, format, recipients, is_active
     FROM saved_reports WHERE id = $1`,
    [id]
  );
  const existing = existingRows[0];
  if (!existing) throw new AppError(404, 'Saved report not found');
  if (!actor.isSuperAdmin && existing.owner_id !== actor.id) {
    throw new AppError(403, 'Forbidden');
  }
  const { rows } = await query(
    `UPDATE saved_reports
     SET name = $2, params = $3::jsonb, schedule_cron = $4, timezone = $5,
         format = $6, recipients = $7::jsonb, is_active = $8
     WHERE id = $1
     RETURNING id, owner_id, report_key, name, params, schedule_cron, timezone, format, recipients, is_active, created_at`,
    [
      id,
      data.name ?? existing.name,
      JSON.stringify(data.params ?? existing.params),
      data.schedule_cron !== undefined ? data.schedule_cron : existing.schedule_cron,
      data.timezone !== undefined ? data.timezone : existing.timezone,
      data.format ?? existing.format,
      JSON.stringify(data.recipients ?? existing.recipients),
      data.is_active ?? existing.is_active,
    ]
  );
  return rows[0];
}

export async function deleteSavedReport(id, actor) {
  const { rows } = await query(`SELECT owner_id FROM saved_reports WHERE id = $1`, [id]);
  if (rows.length === 0) throw new AppError(404, 'Saved report not found');
  if (!actor.isSuperAdmin && rows[0].owner_id !== actor.id) {
    throw new AppError(403, 'Forbidden');
  }
  await query(`DELETE FROM saved_reports WHERE id = $1`, [id]);
}
