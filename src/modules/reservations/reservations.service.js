import { query, tx } from '../../database/db.js';
import { invalidateHotelCache } from '../../common/cache.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';
import { loadUserPermissions } from '../../common/permissions.js';
import {
  decodeCursor,
  encodeCursor,
  escapeLike,
} from '../../common/validation.js';
import {
  getHotelLocalDate,
  getStayDates,
  round2,
} from '../../common/dates.js';
import {
  holdInventory,
  releaseHeldInventory,
  releaseInventory,
  takeInventory,
} from '../inventory/inventory.service.js';
import { calculateQuote } from '../pricing/pricing.service.js';
import { consumePromotionUsage } from '../promotions/promotions.service.js';
import { evaluateCancellationPenalty } from '../cancellation-policies/cancellation-policies.service.js';
import { findOrCreateGuestForBooking } from '../guests/guests.service.js';
import {
  assertValidTransition,
  generateConfirmationNo,
  maskEmail,
  maskPhone,
} from './reservations.helpers.js';

const PAGE_SIZE = 50;

async function hasHotelPermission(user, hotelId, key) {
  if (user.isSuperAdmin) return true;
  const perms = await loadUserPermissions(user.id);
  return perms.global.has(key) || Boolean(perms.byHotel.get(hotelId)?.has(key));
}

async function pickupGroupBlock(client, hotelId, groupId, roomTypeId, checkIn, checkOut, qty = 1) {
  const nights = getStayDates(checkIn, checkOut);
  for (const stayDate of nights) {
    const blockRes = await client.query(
      `UPDATE group_blocks gb
       SET rooms_picked_up = rooms_picked_up + $4
       FROM group_bookings g
       WHERE g.id = gb.group_id
         AND g.hotel_id = $1
         AND gb.group_id = $2
         AND gb.room_type_id = $3
         AND gb.stay_date = $5::date
         AND (gb.rooms_blocked - gb.rooms_picked_up) >= $4
       RETURNING gb.id`,
      [hotelId, groupId, roomTypeId, qty, stayDate]
    );
    if (blockRes.rowCount === 0) {
      throw new AppError(409, `Insufficient group block rooms on ${stayDate}`);
    }

    await client.query(
      `UPDATE room_inventory
       SET group_blocked = GREATEST(0, group_blocked - $4),
           sold = sold + $4
       WHERE hotel_id = $1 AND room_type_id = $2 AND stay_date = $3::date`,
      [hotelId, roomTypeId, stayDate, qty]
    );
  }
}

async function insertOutboxEvent(client, hotelId, eventType, payload) {
  await client.query(
    `INSERT INTO outbox_events (hotel_id, event_type, payload)
     VALUES ($1, $2, $3::jsonb)`,
    [hotelId, eventType, JSON.stringify(payload)]
  );
}

async function insertReservationEvent(client, reservationId, hotelId, eventType, actorId, data = {}) {
  await client.query(
    `INSERT INTO reservation_events (reservation_id, hotel_id, event_type, actor_id, data)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [reservationId, hotelId, eventType, actorId ?? null, JSON.stringify(data)]
  );
}

async function recalculateHeaderTotals(client, reservationId) {
  const { rows } = await client.query(
    `SELECT
       COALESCE(SUM(rn.base_rate + rn.extras), 0)::numeric(12,2) AS subtotal,
       COALESCE(SUM(rn.discount), 0)::numeric(12,2) AS discount_amount,
       COALESCE(SUM(rn.tax), 0)::numeric(12,2) AS tax_amount,
       COALESCE(SUM(rr.total_amount), 0)::numeric(12,2) AS total_amount
     FROM reservation_rooms rr
     LEFT JOIN reservation_nights rn ON rn.reservation_room_id = rr.id
     WHERE rr.reservation_id = $1 AND rr.status <> 'cancelled'`,
    [reservationId]
  );
  const totals = rows[0];
  await client.query(
    `UPDATE reservations
     SET subtotal = $2, discount_amount = $3, tax_amount = $4, total_amount = $5, updated_at = NOW()
     WHERE id = $1`,
    [reservationId, totals.subtotal, totals.discount_amount, totals.tax_amount, totals.total_amount]
  );
  return totals;
}

export async function createHold(hotelId, data, actor) {
  const hold = await tx(async (client) => {
    const { rows: hotelRows } = await client.query(
      `SELECT id, timezone FROM hotels WHERE id = $1 AND deleted_at IS NULL`,
      [hotelId]
    );
    if (hotelRows.length === 0) throw new AppError(404, 'Hotel not found');

    const today = getHotelLocalDate(hotelRows[0].timezone);
    if (data.check_in < today) {
      throw new AppError(400, 'check_in cannot be in the past');
    }

    const { rowCount: rtOk } = await client.query(
      `SELECT 1 FROM room_types WHERE id = $1 AND hotel_id = $2 AND deleted_at IS NULL AND is_active = TRUE`,
      [data.room_type_id, hotelId]
    );
    if (rtOk === 0) throw new AppError(400, 'Active room type does not belong to this hotel');

    await holdInventory(client, hotelId, data.room_type_id, data.check_in, data.check_out, data.rooms);

    const { rows } = await client.query(
      `INSERT INTO inventory_holds (hotel_id, room_type_id, check_in, check_out, rooms, session_key, expires_at)
       VALUES ($1, $2, $3::date, $4::date, $5, $6, NOW() + INTERVAL '15 minutes')
       RETURNING id, hotel_id, room_type_id, check_in::text AS check_in, check_out::text AS check_out,
                 rooms, session_key, expires_at, released_at, created_at`,
      [hotelId, data.room_type_id, data.check_in, data.check_out, data.rooms, data.session_key ?? null]
    );
    return rows[0];
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'hold.create',
    entity: 'inventory_hold',
    entityId: hold.id,
    hotelId,
    meta: { room_type_id: hold.room_type_id, check_in: hold.check_in, check_out: hold.check_out, rooms: hold.rooms },
  });
  return hold;
}

export async function releaseHold(hotelId, holdId, actor) {
  await tx(async (client) => {
    const { rows } = await client.query(
      `SELECT id, room_type_id, check_in::text AS check_in, check_out::text AS check_out, rooms, released_at
       FROM inventory_holds
       WHERE id = $1 AND hotel_id = $2
       FOR UPDATE`,
      [holdId, hotelId]
    );
    const hold = rows[0];
    if (!hold) throw new AppError(404, 'Hold not found');
    if (hold.released_at) return;

    await releaseHeldInventory(client, hotelId, hold.room_type_id, hold.check_in, hold.check_out, hold.rooms);
    await client.query(`UPDATE inventory_holds SET released_at = NOW() WHERE id = $1`, [holdId]);
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'hold.release',
    entity: 'inventory_hold',
    entityId: holdId,
    hotelId,
  });
}

export async function releaseExpiredHolds() {
  const released = await tx(async (client) => {
    const { rows } = await client.query(
      `SELECT id, hotel_id, room_type_id, check_in::text AS check_in, check_out::text AS check_out, rooms
       FROM inventory_holds
       WHERE released_at IS NULL AND expires_at <= NOW()
       ORDER BY hotel_id, room_type_id, check_in
       FOR UPDATE SKIP LOCKED`
    );

    for (const hold of rows) {
      await releaseHeldInventory(client, hold.hotel_id, hold.room_type_id, hold.check_in, hold.check_out, hold.rooms);
      await client.query(`UPDATE inventory_holds SET released_at = NOW() WHERE id = $1`, [hold.id]);
    }
    return rows;
  });

  for (const hotelId of new Set(released.map((h) => h.hotel_id))) {
    invalidateHotelCache(hotelId);
  }
  return { releasedCount: released.length };
}

export async function getReservationById(hotelId, id, executor = { query }) {
  const { rows: resRows } = await executor.query(
    `SELECT id, hotel_id, confirmation_no, status, source, channel_ref,
            group_id, guest_id, contact_name, contact_email, contact_phone,
            currency_code, subtotal, discount_amount, tax_amount, total_amount,
            promo_code, special_requests, idempotency_key, version,
            cancelled_at, cancel_reason, cancellation_fee,
            created_by, created_at, updated_at
     FROM reservations
     WHERE id = $1 AND hotel_id = $2`,
    [id, hotelId]
  );
  const reservation = resRows[0];
  if (!reservation) throw new AppError(404, 'Reservation not found');

  const [roomsRes, nightsRes, eventsRes] = await Promise.all([
    executor.query(
      `SELECT rr.id, rr.reservation_id, rr.hotel_id,
              rr.room_type_id, rt.code AS room_type_code, rt.name AS room_type_name,
              rr.rate_plan_id, rp.code AS rate_plan_code, rp.name AS rate_plan_name,
              rr.check_in::text AS check_in, rr.check_out::text AS check_out,
              rr.adults, rr.children, rr.assigned_room_id, r.room_number AS assigned_room_number,
              rr.status, rr.total_amount
       FROM reservation_rooms rr
       JOIN room_types rt ON rt.id = rr.room_type_id
       JOIN rate_plans rp ON rp.id = rr.rate_plan_id
       LEFT JOIN rooms r ON r.id = rr.assigned_room_id
       WHERE rr.reservation_id = $1
       ORDER BY rr.check_in ASC, rr.id ASC`,
      [id]
    ),
    executor.query(
      `SELECT rn.reservation_room_id, rn.stay_date::text AS stay_date,
              rn.base_rate, rn.extras, rn.discount, rn.tax
       FROM reservation_nights rn
       JOIN reservation_rooms rr ON rr.id = rn.reservation_room_id
       WHERE rr.reservation_id = $1
       ORDER BY rn.stay_date ASC`,
      [id]
    ),
    executor.query(
      `SELECT id, event_type, actor_id, data, created_at
       FROM reservation_events
       WHERE reservation_id = $1
       ORDER BY created_at ASC, id ASC`,
      [id]
    ),
  ]);

  const nightsByRoom = new Map();
  for (const n of nightsRes.rows) {
    const list = nightsByRoom.get(n.reservation_room_id) ?? [];
    list.push(n);
    nightsByRoom.set(n.reservation_room_id, list);
  }

  return {
    ...reservation,
    rooms: roomsRes.rows.map((rm) => ({
      ...rm,
      nights: nightsByRoom.get(rm.id) ?? [],
    })),
    events: eventsRes.rows,
  };
}

export async function createReservation(hotelId, data, actor, idempotencyKey = null) {
  if (idempotencyKey) {
    const existing = await query(
      `SELECT id FROM reservations WHERE hotel_id = $1 AND idempotency_key = $2`,
      [hotelId, idempotencyKey]
    );
    if (existing.rows[0]) {
      const full = await getReservationById(hotelId, existing.rows[0].id);
      return { reservation: full, replayed: true };
    }
  }

  const canOverrideRate = data.rooms.some((r) => r.override_total !== undefined)
    ? await hasHotelPermission(actor, hotelId, 'reservation.override_rate')
    : false;

  if (data.rooms.some((r) => r.override_total !== undefined) && !canOverrideRate) {
    throw new AppError(403, 'override_rate permission is required to override prices');
  }

  // Resolve guest profile before starting the short booking transaction.
  let resolvedGuestId = data.guest_id ?? null;
  let guestWarning = null;
  if (resolvedGuestId) {
    const { rows: gRows } = await query(
      `SELECT id, is_blacklisted, blacklist_reason FROM guests WHERE id = $1 AND deleted_at IS NULL`,
      [resolvedGuestId]
    );
    if (gRows.length === 0) throw new AppError(400, 'Guest profile not found');
    if (gRows[0].is_blacklisted) {
      guestWarning = `Guest is blacklisted${gRows[0].blacklist_reason ? `: ${gRows[0].blacklist_reason}` : ''}`;
    }
    await query(
      `INSERT INTO guest_hotel_links (guest_id, hotel_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [resolvedGuestId, hotelId]
    );
  } else {
    const { rows: hRows } = await query(
      `SELECT country_code FROM hotels WHERE id = $1 AND deleted_at IS NULL`,
      [hotelId]
    );
    const { guest, duplicates } = await findOrCreateGuestForBooking({ query }, {
      contactName: data.contact_name,
      contactEmail: data.contact_email,
      contactPhone: data.contact_phone,
      hotelId,
      actorId: actor.id,
      defaultCountry: hRows[0]?.country_code || 'IN',
    });
    if (duplicates.length > 0) {
      const err = new AppError(409, 'Multiple matching guest profiles found; specify guest_id');
      err.details = { duplicate_candidates: duplicates };
      throw err;
    }
    resolvedGuestId = guest?.id ?? null;
    if (guest?.is_blacklisted) {
      guestWarning = `Guest is blacklisted${guest.blacklist_reason ? `: ${guest.blacklist_reason}` : ''}`;
    }
  }

  let outcome;
  try {
    outcome = await tx(async (client) => {
      if (idempotencyKey) {
        const existingInTx = await client.query(
          `SELECT id FROM reservations WHERE hotel_id = $1 AND idempotency_key = $2`,
          [hotelId, idempotencyKey]
        );
        if (existingInTx.rows[0]) {
          const full = await getReservationById(hotelId, existingInTx.rows[0].id, client);
          return { reservation: full, replayed: true, hotelCode: null };
        }
      }

      const { rows: hotelRows } = await client.query(
        `SELECT id, code, currency_code, timezone FROM hotels WHERE id = $1 AND deleted_at IS NULL`,
        [hotelId]
      );
      const hotel = hotelRows[0];
      if (!hotel) throw new AppError(404, 'Hotel not found');

      if (data.group_id) {
        const { rowCount: grpOk } = await client.query(
          `SELECT 1 FROM group_bookings WHERE id = $1 AND hotel_id = $2 AND status IN ('tentative','definite')`,
          [data.group_id, hotelId]
        );
        if (grpOk === 0) throw new AppError(400, 'Active group booking not found for this hotel');
      }

      // If a hold is supplied, release it inside this transaction so inventory moves atomically from held to sold.
      if (data.hold_id) {
        const { rows: holdRows } = await client.query(
          `SELECT id, room_type_id, check_in::text AS check_in, check_out::text AS check_out,
                  rooms, expires_at, released_at
           FROM inventory_holds
           WHERE id = $1 AND hotel_id = $2
           FOR UPDATE`,
          [data.hold_id, hotelId]
        );
        const hold = holdRows[0];
        if (!hold || hold.released_at || new Date(hold.expires_at) <= new Date()) {
          throw new AppError(409, 'Hold is invalid, released, or expired');
        }
        await releaseHeldInventory(client, hotelId, hold.room_type_id, hold.check_in, hold.check_out, hold.rooms);
        await client.query(`UPDATE inventory_holds SET released_at = NOW() WHERE id = $1`, [hold.id]);
      }

      // Sort rooms by (room_type_id, check_in) to prevent deadlocks on multi-room bookings.
      const sortedRooms = [...data.rooms].sort((a, b) =>
        a.room_type_id.localeCompare(b.room_type_id) || a.check_in.localeCompare(b.check_in)
      );

      const quotedRooms = [];
      let totalSubtotal = 0;
      let totalDiscount = 0;
      let totalTax = 0;
      let grandTotal = 0;
      const overrides = [];
      const consumedPromoIds = new Set();

      for (const roomInput of sortedRooms) {
        const promoCode = roomInput.promo_code ?? data.promo_code ?? null;
        const quote = await calculateQuote(
          hotelId,
          {
            room_type_id: roomInput.room_type_id,
            rate_plan_id: roomInput.rate_plan_id,
            check_in: roomInput.check_in,
            check_out: roomInput.check_out,
            adults: roomInput.adults,
            children: roomInput.children,
            rooms: 1,
            promo_code: promoCode,
            package_ids: roomInput.package_ids,
          },
          client,
          { ignoreAvailability: Boolean(data.group_id) }
        );

        if (!quote.is_sellable) {
          throw new AppError(409, quote.restrictions.join('; '));
        }

        if (data.group_id) {
          await pickupGroupBlock(
            client,
            hotelId,
            data.group_id,
            roomInput.room_type_id,
            roomInput.check_in,
            roomInput.check_out,
            1
          );
        } else {
          await takeInventory(
            client,
            hotelId,
            roomInput.room_type_id,
            roomInput.check_in,
            roomInput.check_out,
            1
          );
        }

        for (const promo of quote.applied_promotions) {
          if (!consumedPromoIds.has(promo.id)) {
            await consumePromotionUsage(client, promo.id);
            consumedPromoIds.add(promo.id);
          }
        }

        const roomFinalTotal =
          roomInput.override_total !== undefined
            ? round2(roomInput.override_total)
            : quote.total_amount;

        if (roomInput.override_total !== undefined) {
          overrides.push({
            room_type_id: roomInput.room_type_id,
            quoted_total: quote.total_amount,
            override_total: roomFinalTotal,
            reason: roomInput.override_reason,
          });
        }

        totalSubtotal = round2(totalSubtotal + quote.subtotal);
        totalDiscount = round2(totalDiscount + quote.discount_amount);
        totalTax = round2(totalTax + quote.tax_amount);
        grandTotal = round2(grandTotal + roomFinalTotal);

        quotedRooms.push({ input: roomInput, quote, finalTotal: roomFinalTotal });
      }

      // Insert reservation header with collision retry on confirmation_no.
      let reservationRow;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const confirmationNo = generateConfirmationNo(hotel.code || 'HTL');
        try {
          const { rows } = await client.query(
            `INSERT INTO reservations (
               hotel_id, confirmation_no, status, source, channel_ref, group_id, guest_id,
               contact_name, contact_email, contact_phone, currency_code,
               subtotal, discount_amount, tax_amount, total_amount,
               promo_code, special_requests, idempotency_key, created_by
             )
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
             RETURNING id, confirmation_no`,
            [
              hotelId,
              confirmationNo,
              data.status,
              data.source,
              data.channel_ref ?? null,
              data.group_id ?? null,
              resolvedGuestId,
              data.contact_name,
              data.contact_email ?? null,
              data.contact_phone ?? null,
              hotel.currency_code,
              totalSubtotal,
              totalDiscount,
              totalTax,
              grandTotal,
              data.promo_code ?? null,
              data.special_requests ?? null,
              idempotencyKey,
              actor.id,
            ]
          );
          reservationRow = rows[0];
          break;
        } catch (err) {
          if (err?.code === '23505' && err.constraint === 'reservations_confirmation_no_key') {
            continue;
          }
          throw err;
        }
      }
      if (!reservationRow) {
        throw new AppError(500, 'Could not generate unique confirmation number');
      }

      for (const qr of quotedRooms) {
        const { rows: rrRows } = await client.query(
          `INSERT INTO reservation_rooms (
             reservation_id, hotel_id, room_type_id, rate_plan_id,
             check_in, check_out, adults, children, status, total_amount
           )
           VALUES ($1,$2,$3,$4,$5::date,$6::date,$7,$8,$9,$10)
           RETURNING id`,
          [
            reservationRow.id,
            hotelId,
            qr.input.room_type_id,
            qr.input.rate_plan_id,
            qr.input.check_in,
            qr.input.check_out,
            qr.input.adults,
            qr.input.children,
            data.status === 'pending' ? 'confirmed' : data.status,
            qr.finalTotal,
          ]
        );
        const rrId = rrRows[0].id;

        if (resolvedGuestId) {
          await client.query(
            `INSERT INTO reservation_guests (reservation_room_id, guest_id, guest_type, is_primary)
             VALUES ($1, $2, 'adult', TRUE)
             ON CONFLICT (reservation_room_id, guest_id) DO NOTHING`,
            [rrId, resolvedGuestId]
          );
        }

        if (qr.quote.per_night.length > 0) {
          await client.query(
            `INSERT INTO reservation_nights (reservation_room_id, stay_date, base_rate, extras, discount, tax)
             SELECT $1, d::date, b, e, disc, t
             FROM unnest($2::text[], $3::numeric[], $4::numeric[], $5::numeric[], $6::numeric[])
               AS x(d, b, e, disc, t)`,
            [
              rrId,
              qr.quote.per_night.map((n) => n.stay_date),
              qr.quote.per_night.map((n) => n.base_rate),
              qr.quote.per_night.map((n) => n.extras),
              qr.quote.per_night.map((n) => n.discount),
              qr.quote.per_night.map((n) => n.tax),
            ]
          );
        }
      }

      await insertReservationEvent(client, reservationRow.id, hotelId, 'created', actor.id, {
        confirmation_no: reservationRow.confirmation_no,
        rooms_count: quotedRooms.length,
        total_amount: grandTotal,
        overrides,
      });

      await insertOutboxEvent(client, hotelId, 'reservation.created', {
        reservation_id: reservationRow.id,
        confirmation_no: reservationRow.confirmation_no,
      });

      const full = await getReservationById(hotelId, reservationRow.id, client);
      return { reservation: full, replayed: false, overrides };
    });
  } catch (err) {
    if (err?.code === '23505' && idempotencyKey && err.constraint === 'reservations_idem_uq') {
      const winner = await query(
        `SELECT id FROM reservations WHERE hotel_id = $1 AND idempotency_key = $2`,
        [hotelId, idempotencyKey]
      );
      if (winner.rows[0]) {
        return { reservation: await getReservationById(hotelId, winner.rows[0].id), replayed: true };
      }
    }
    throw err;
  }

  if (!outcome.replayed) {
    invalidateHotelCache(hotelId);
    await writeAuditLog({
      actorId: actor.id,
      action: 'reservation.create',
      entity: 'reservation',
      entityId: outcome.reservation.id,
      hotelId,
      meta: {
        confirmation_no: outcome.reservation.confirmation_no,
        total_amount: outcome.reservation.total_amount,
        overrides: outcome.overrides,
      },
    });
  }

  return {
    reservation: outcome.reservation,
    replayed: outcome.replayed,
    ...(guestWarning ? { warnings: [guestWarning] } : {}),
  };
}

export async function listReservations(hotelId, filters, actor) {
  const canViewPii = await hasHotelPermission(actor, hotelId, 'reservation.edit');

  const conditions = ['r.hotel_id = $1'];
  const params = [hotelId];

  if (filters.status) {
    params.push(filters.status);
    conditions.push(`r.status = $${params.length}`);
  }
  if (filters.confirmation_no) {
    params.push(filters.confirmation_no.toUpperCase());
    conditions.push(`upper(r.confirmation_no) = $${params.length}`);
  }
  if (filters.name) {
    params.push(`%${escapeLike(filters.name)}%`);
    conditions.push(`r.contact_name ILIKE $${params.length} ESCAPE '\\'`);
  }
  if (filters.email) {
    params.push(`%${escapeLike(filters.email)}%`);
    conditions.push(`r.contact_email ILIKE $${params.length} ESCAPE '\\'`);
  }
  if (filters.from || filters.to) {
    const subConds = ['rr2.reservation_id = r.id'];
    if (filters.from) {
      params.push(filters.from);
      subConds.push(`rr2.check_out > $${params.length}::date`);
    }
    if (filters.to) {
      params.push(filters.to);
      subConds.push(`rr2.check_in <= $${params.length}::date`);
    }
    conditions.push(`EXISTS (SELECT 1 FROM reservation_rooms rr2 WHERE ${subConds.join(' AND ')})`);
  }
  if (filters.cursor) {
    const decoded = decodeCursor(filters.cursor);
    if (typeof decoded.v !== 'string' || Number.isNaN(Date.parse(decoded.v))) {
      throw new AppError(400, 'Invalid cursor');
    }
    params.push(decoded.v, decoded.id);
    conditions.push(`(r.created_at, r.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`);
  }

  params.push(PAGE_SIZE + 1);
  const { rows } = await query(
    `SELECT r.id, r.hotel_id, r.confirmation_no, r.status, r.source, r.group_id,
            r.contact_name, r.contact_email, r.contact_phone,
            r.currency_code, r.total_amount, r.version,
            r.created_at, r.created_at::text AS _cursor_ts,
            COALESCE(
              json_agg(
                json_build_object(
                  'id', rr.id,
                  'room_type_id', rr.room_type_id,
                  'room_type_name', rt.name,
                  'check_in', rr.check_in::text,
                  'check_out', rr.check_out::text,
                  'assigned_room_id', rr.assigned_room_id,
                  'status', rr.status
                ) ORDER BY rr.check_in ASC
              ) FILTER (WHERE rr.id IS NOT NULL),
              '[]'::json
            ) AS rooms
     FROM reservations r
     LEFT JOIN reservation_rooms rr ON rr.reservation_id = r.id
     LEFT JOIN room_types rt ON rt.id = rr.room_type_id
     WHERE ${conditions.join(' AND ')}
     GROUP BY r.id
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT $${params.length}`,
    params
  );

  const hasMore = rows.length > PAGE_SIZE;
  const pageRows = hasMore ? rows.slice(0, PAGE_SIZE) : rows;
  const lastRow = pageRows[pageRows.length - 1];

  const data = pageRows.map(({ _cursor_ts, ...row }) => ({
    ...row,
    contact_email: canViewPii ? row.contact_email : maskEmail(row.contact_email),
    contact_phone: canViewPii ? row.contact_phone : maskPhone(row.contact_phone),
  }));

  return {
    data,
    nextCursor: hasMore && lastRow ? encodeCursor(lastRow._cursor_ts, lastRow.id) : null,
  };
}

export async function updateReservation(hotelId, id, data, actor) {
  const updated = await tx(async (client) => {
    const { rows: existingRows } = await client.query(
      `SELECT * FROM reservations WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [id, hotelId]
    );
    const existing = existingRows[0];
    if (!existing) throw new AppError(404, 'Reservation not found');

    if (existing.version !== data.version) {
      throw new AppError(409, 'Reservation version conflict; reload and retry');
    }

    if (['cancelled', 'checked_out', 'no_show'].includes(existing.status)) {
      throw new AppError(409, `Reservation with status '${existing.status}' is read-only`);
    }

    const nextStatus = data.status ?? existing.status;
    assertValidTransition(existing.status, nextStatus);

    await client.query(
      `UPDATE reservations
       SET status = $3,
           contact_name = $4,
           contact_email = $5,
           contact_phone = $6,
           special_requests = $7,
           version = version + 1,
           updated_at = NOW()
       WHERE id = $1 AND hotel_id = $2`,
      [
        id,
        hotelId,
        nextStatus,
        data.contact_name ?? existing.contact_name,
        data.contact_email !== undefined ? data.contact_email : existing.contact_email,
        data.contact_phone !== undefined ? data.contact_phone : existing.contact_phone,
        data.special_requests !== undefined ? data.special_requests : existing.special_requests,
      ]
    );

    if (nextStatus !== existing.status) {
      await client.query(
        `UPDATE reservation_rooms SET status = $2 WHERE reservation_id = $1 AND status <> 'cancelled'`,
        [id, nextStatus === 'pending' ? 'confirmed' : nextStatus]
      );
    }

    await insertReservationEvent(client, id, hotelId, 'modified', actor.id, {
      before: {
        status: existing.status,
        contact_name: existing.contact_name,
        special_requests: existing.special_requests,
      },
      after: {
        status: nextStatus,
        contact_name: data.contact_name ?? existing.contact_name,
        special_requests: data.special_requests !== undefined ? data.special_requests : existing.special_requests,
      },
    });

    return getReservationById(hotelId, id, client);
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'reservation.update',
    entity: 'reservation',
    entityId: id,
    hotelId,
    meta: { version: updated.version, status: updated.status },
  });
  return updated;
}

export async function addReservationRoom(hotelId, id, { version, room: roomInput }, actor) {
  const updated = await tx(async (client) => {
    const { rows: resRows } = await client.query(
      `SELECT id, status, version FROM reservations WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [id, hotelId]
    );
    const reservation = resRows[0];
    if (!reservation) throw new AppError(404, 'Reservation not found');
    if (reservation.version !== version) throw new AppError(409, 'Reservation version conflict; reload and retry');
    if (['cancelled', 'checked_out', 'no_show'].includes(reservation.status)) {
      throw new AppError(409, `Reservation with status '${reservation.status}' is read-only`);
    }

    const quote = await calculateQuote(hotelId, { ...roomInput, rooms: 1 }, client);
    if (!quote.is_sellable) throw new AppError(409, quote.restrictions.join('; '));

    await takeInventory(client, hotelId, roomInput.room_type_id, roomInput.check_in, roomInput.check_out, 1);

    const { rows: rrRows } = await client.query(
      `INSERT INTO reservation_rooms (
         reservation_id, hotel_id, room_type_id, rate_plan_id,
         check_in, check_out, adults, children, status, total_amount
       )
       VALUES ($1,$2,$3,$4,$5::date,$6::date,$7,$8,'confirmed',$9)
       RETURNING id`,
      [id, hotelId, roomInput.room_type_id, roomInput.rate_plan_id, roomInput.check_in, roomInput.check_out, roomInput.adults, roomInput.children, quote.total_amount]
    );
    const rrId = rrRows[0].id;

    await client.query(
      `INSERT INTO reservation_nights (reservation_room_id, stay_date, base_rate, extras, discount, tax)
       SELECT $1, d::date, b, e, disc, t
       FROM unnest($2::text[], $3::numeric[], $4::numeric[], $5::numeric[], $6::numeric[]) AS x(d, b, e, disc, t)`,
      [
        rrId,
        quote.per_night.map((n) => n.stay_date),
        quote.per_night.map((n) => n.base_rate),
        quote.per_night.map((n) => n.extras),
        quote.per_night.map((n) => n.discount),
        quote.per_night.map((n) => n.tax),
      ]
    );

    await recalculateHeaderTotals(client, id);
    await client.query(`UPDATE reservations SET version = version + 1, updated_at = NOW() WHERE id = $1`, [id]);

    await insertReservationEvent(client, id, hotelId, 'room_added', actor.id, {
      reservation_room_id: rrId,
      room_type_id: roomInput.room_type_id,
      check_in: roomInput.check_in,
      check_out: roomInput.check_out,
      total_amount: quote.total_amount,
    });

    return getReservationById(hotelId, id, client);
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'reservation.room_added',
    entity: 'reservation',
    entityId: id,
    hotelId,
    meta: { version: updated.version },
  });
  return updated;
}

export async function modifyReservationRoom(hotelId, reservationId, roomId, data, actor) {
  const updated = await tx(async (client) => {
    const { rows: resRows } = await client.query(
      `SELECT id, status, version FROM reservations WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [reservationId, hotelId]
    );
    const reservation = resRows[0];
    if (!reservation) throw new AppError(404, 'Reservation not found');
    if (reservation.version !== data.version) {
      throw new AppError(409, 'Reservation version conflict; reload and retry');
    }
    if (['cancelled', 'checked_out', 'no_show'].includes(reservation.status)) {
      throw new AppError(409, `Reservation with status '${reservation.status}' is read-only`);
    }

    const { rows: rrRows } = await client.query(
      `SELECT id, room_type_id, rate_plan_id,
              check_in::text AS check_in, check_out::text AS check_out,
              adults, children, status, total_amount
       FROM reservation_rooms
       WHERE id = $1 AND reservation_id = $2 AND hotel_id = $3
       FOR UPDATE`,
      [roomId, reservationId, hotelId]
    );
    const existing = rrRows[0];
    if (!existing) throw new AppError(404, 'Reservation room not found');

    const next = {
      room_type_id: data.room_type_id ?? existing.room_type_id,
      rate_plan_id: data.rate_plan_id ?? existing.rate_plan_id,
      check_in: data.check_in ?? existing.check_in,
      check_out: data.check_out ?? existing.check_out,
      adults: data.adults ?? existing.adults,
      children: data.children ?? existing.children,
      promo_code: data.promo_code ?? null,
      package_ids: data.package_ids ?? [],
    };
    if (next.check_out <= next.check_in) {
      throw new AppError(400, 'check_out must be after check_in');
    }

    // Release old nights, take new nights, and reprice in the same transaction.
    await releaseInventory(client, hotelId, existing.room_type_id, existing.check_in, existing.check_out, 1);

    const quote = await calculateQuote(hotelId, { ...next, rooms: 1 }, client);
    if (!quote.is_sellable) throw new AppError(409, quote.restrictions.join('; '));

    await takeInventory(client, hotelId, next.room_type_id, next.check_in, next.check_out, 1);

    await client.query(
      `UPDATE reservation_rooms
       SET room_type_id = $3, rate_plan_id = $4,
           check_in = $5::date, check_out = $6::date,
           adults = $7, children = $8,
           assigned_room_id = CASE WHEN room_type_id <> $3 OR check_in <> $5::date OR check_out <> $6::date THEN NULL ELSE assigned_room_id END,
           total_amount = $9
       WHERE id = $1 AND reservation_id = $2`,
      [roomId, reservationId, next.room_type_id, next.rate_plan_id, next.check_in, next.check_out, next.adults, next.children, quote.total_amount]
    );

    await client.query(`DELETE FROM reservation_nights WHERE reservation_room_id = $1`, [roomId]);
    await client.query(
      `INSERT INTO reservation_nights (reservation_room_id, stay_date, base_rate, extras, discount, tax)
       SELECT $1, d::date, b, e, disc, t
       FROM unnest($2::text[], $3::numeric[], $4::numeric[], $5::numeric[], $6::numeric[]) AS x(d, b, e, disc, t)`,
      [
        roomId,
        quote.per_night.map((n) => n.stay_date),
        quote.per_night.map((n) => n.base_rate),
        quote.per_night.map((n) => n.extras),
        quote.per_night.map((n) => n.discount),
        quote.per_night.map((n) => n.tax),
      ]
    );

    await recalculateHeaderTotals(client, reservationId);
    await client.query(`UPDATE reservations SET version = version + 1, updated_at = NOW() WHERE id = $1`, [reservationId]);

    await insertReservationEvent(client, reservationId, hotelId, 'modified', actor.id, {
      reservation_room_id: roomId,
      before: existing,
      after: { ...next, total_amount: quote.total_amount },
    });

    return getReservationById(hotelId, reservationId, client);
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'reservation.room_modified',
    entity: 'reservation',
    entityId: reservationId,
    hotelId,
    meta: { reservation_room_id: roomId, version: updated.version },
  });
  return updated;
}

export async function cancelReservation(hotelId, id, { reason } = {}, actor, { now = new Date() } = {}) {
  const result = await tx(async (client) => {
    const { rows: resRows } = await client.query(
      `SELECT id, status, confirmation_no, total_amount
       FROM reservations
       WHERE id = $1 AND hotel_id = $2
       FOR UPDATE`,
      [id, hotelId]
    );
    const reservation = resRows[0];
    if (!reservation) throw new AppError(404, 'Reservation not found');
    if (reservation.status === 'checked_in') {
      throw new AppError(409, 'Cannot cancel a checked-in reservation; use early departure');
    }
    assertValidTransition(reservation.status, 'cancelled');

    const { rows: hotelRows } = await client.query(
      `SELECT timezone, check_in_time::text AS check_in_time FROM hotels WHERE id = $1`,
      [hotelId]
    );
    const hotel = hotelRows[0];

    const { rows: rrRows } = await client.query(
      `SELECT rr.id, rr.room_type_id, rr.check_in::text AS check_in, rr.check_out::text AS check_out,
              rr.status, rr.total_amount, cp.rules AS policy_rules,
              (SELECT (rn.base_rate + rn.extras - rn.discount + rn.tax)
               FROM reservation_nights rn
               WHERE rn.reservation_room_id = rr.id
               ORDER BY rn.stay_date ASC LIMIT 1) AS first_night_amount
       FROM reservation_rooms rr
       JOIN rate_plans rp ON rp.id = rr.rate_plan_id
       LEFT JOIN cancellation_policies cp ON cp.id = rp.cancellation_policy_id
       WHERE rr.reservation_id = $1 AND rr.status = 'confirmed'
       ORDER BY rr.room_type_id, rr.check_in
       FOR UPDATE OF rr`,
      [id]
    );

    let totalFee = 0;
    const feeDetails = [];

    for (const rr of rrRows) {
      await releaseInventory(client, hotelId, rr.room_type_id, rr.check_in, rr.check_out, 1);

      const evalResult = evaluateCancellationPenalty(rr.policy_rules, {
        checkInDate: rr.check_in,
        checkInTime: hotel.check_in_time,
        timezone: hotel.timezone,
        now,
        firstNightAmount: Number(rr.first_night_amount ?? rr.total_amount),
        totalAmount: Number(rr.total_amount),
      });

      totalFee = round2(totalFee + evalResult.fee);
      feeDetails.push({
        reservation_room_id: rr.id,
        fee: evalResult.fee,
        hours_before_check_in: evalResult.hoursBeforeCheckIn,
        matched_rule: evalResult.matchedRule,
      });

      await client.query(`UPDATE reservation_rooms SET status = 'cancelled' WHERE id = $1`, [rr.id]);
    }

    await client.query(
      `UPDATE reservations
       SET status = 'cancelled',
           cancelled_at = NOW(),
           cancel_reason = $3,
           cancellation_fee = $4,
           version = version + 1,
           updated_at = NOW()
       WHERE id = $1 AND hotel_id = $2`,
      [id, hotelId, reason ?? null, totalFee]
    );

    await insertReservationEvent(client, id, hotelId, 'cancelled', actor.id, {
      reason: reason ?? null,
      cancellation_fee: totalFee,
      details: feeDetails,
    });

    // Billing and waitlist hooks via outbox.
    await insertOutboxEvent(client, hotelId, 'reservation.cancelled', {
      reservation_id: id,
      confirmation_no: reservation.confirmation_no,
      cancellation_fee: totalFee,
    });

    const full = await getReservationById(hotelId, id, client);
    return { reservation: full, totalFee, rooms: rrRows };
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'reservation.cancel',
    entity: 'reservation',
    entityId: id,
    hotelId,
    meta: { cancellation_fee: result.totalFee, reason: reason ?? null },
  });

  return result.reservation;
}

export async function assignPhysicalRoom(hotelId, reservationId, { reservation_room_id, room_id, allow_upgrade = false }, actor) {
  let updated;
  try {
    updated = await tx(async (client) => {
      const { rows: rrRows } = await client.query(
        `SELECT id, room_type_id, status, check_in::text AS check_in, check_out::text AS check_out
         FROM reservation_rooms
         WHERE id = $1 AND reservation_id = $2 AND hotel_id = $3
         FOR UPDATE`,
        [reservation_room_id, reservationId, hotelId]
      );
      const resRoom = rrRows[0];
      if (!resRoom) throw new AppError(404, 'Reservation room not found');
      if (!['confirmed', 'checked_in'].includes(resRoom.status)) {
        throw new AppError(409, `Cannot assign a room when status is '${resRoom.status}'`);
      }

      const { rows: roomRows } = await client.query(
        `SELECT id, room_type_id, room_number, status
         FROM rooms
         WHERE id = $1 AND hotel_id = $2 AND deleted_at IS NULL`,
        [room_id, hotelId]
      );
      const room = roomRows[0];
      if (!room) throw new AppError(404, 'Physical room not found in this hotel');
      if (room.status !== 'active') {
        throw new AppError(409, `Room ${room.room_number} is not active (${room.status})`);
      }

      const isUpgrade = room.room_type_id !== resRoom.room_type_id;
      if (isUpgrade && !allow_upgrade) {
        throw new AppError(400, 'Physical room type does not match booked room type (set allow_upgrade=true to record upgrade)');
      }

      await client.query(
        `UPDATE reservation_rooms SET assigned_room_id = $2 WHERE id = $1`,
        [reservation_room_id, room_id]
      );
      await client.query(
        `UPDATE reservations SET version = version + 1, updated_at = NOW() WHERE id = $1`,
        [reservationId]
      );

      await insertReservationEvent(
        client,
        reservationId,
        hotelId,
        isUpgrade ? 'upgraded' : 'room_assigned',
        actor.id,
        {
          reservation_room_id,
          room_id,
          room_number: room.room_number,
          booked_room_type_id: resRoom.room_type_id,
          assigned_room_type_id: room.room_type_id,
        }
      );

      return getReservationById(hotelId, reservationId, client);
    });
  } catch (err) {
    if (err?.code === '23P01') {
      throw new AppError(409, 'Physical room is already assigned for overlapping dates');
    }
    throw err;
  }

  await writeAuditLog({
    actorId: actor.id,
    action: 'reservation.assign_room',
    entity: 'reservation',
    entityId: reservationId,
    hotelId,
    meta: { reservation_room_id, room_id },
  });
  return updated;
}

export async function processNoShows(hotelId = null, { now = new Date() } = {}) {
  const { rows: hotels } = await query(
    `SELECT id, timezone, check_in_time::text AS check_in_time
     FROM hotels
     WHERE deleted_at IS NULL AND ($1::uuid IS NULL OR id = $1::uuid)`,
    [hotelId]
  );

  let markedCount = 0;
  for (const hotel of hotels) {
    const today = getHotelLocalDate(hotel.timezone, now);
    const affected = await tx(async (client) => {
      const { rows } = await client.query(
        `SELECT rr.id, rr.reservation_id, rr.room_type_id,
                rr.check_in::text AS check_in, rr.check_out::text AS check_out
         FROM reservation_rooms rr
         JOIN reservations r ON r.id = rr.reservation_id
         WHERE rr.hotel_id = $1
           AND r.status = 'confirmed'
           AND rr.status = 'confirmed'
           AND rr.check_in < $2::date
         FOR UPDATE OF rr, r`,
        [hotel.id, today]
      );

      for (const rr of rows) {
        await client.query(`UPDATE reservation_rooms SET status = 'no_show' WHERE id = $1`, [rr.id]);
        const releaseFrom = rr.check_in < today ? today : rr.check_in;
        if (releaseFrom < rr.check_out) {
          await releaseInventory(client, hotel.id, rr.room_type_id, releaseFrom, rr.check_out, 1);
        }
        await client.query(
          `UPDATE reservations SET status = 'no_show', version = version + 1, updated_at = NOW()
           WHERE id = $1 AND status = 'confirmed'`,
          [rr.reservation_id]
        );
        await insertReservationEvent(client, rr.reservation_id, hotel.id, 'no_show', null, {
          reservation_room_id: rr.id,
          released_from: releaseFrom,
        });
      }
      return rows.length;
    });

    if (affected > 0) {
      markedCount += affected;
      invalidateHotelCache(hotel.id);
    }
  }

  return { markedCount };
}
