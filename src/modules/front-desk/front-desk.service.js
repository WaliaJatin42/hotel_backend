import { query, tx } from '../../database/db.js';
import { cache, invalidateHotelCache } from '../../common/cache.js';
import { enqueueOutboxEvent } from '../../common/outbox.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';
import { getHotelLocalDate, round2 } from '../../common/dates.js';
import { releaseInventory, takeInventory } from '../inventory/inventory.service.js';
import { calculateQuote } from '../pricing/pricing.service.js';
import { createReservation } from '../reservations/reservations.service.js';
import { evaluateCancellationPenalty } from '../cancellation-policies/cancellation-policies.service.js';
import { earnPointsInTx } from '../loyalty/loyalty.service.js';
import { getRealStayBalance } from '../billing/billing.service.js';
import { changeRoomHousekeepingStatus } from '../housekeeping/housekeeping.service.js';

// Wired directly to real folio balances from Domain 6 (Billing).
export async function getStayBalanceStub(client, stayId) {
  return getRealStayBalance(client, stayId);
}

async function getHotelAndSettings(executor, hotelId) {
  const { rows } = await executor.query(
    `SELECT h.id, h.timezone, h.currency_code, h.check_in_time::text AS check_in_time,
            COALESCE(hs.settings, '{}'::jsonb) AS settings
     FROM hotels h
     LEFT JOIN hotel_settings hs ON hs.hotel_id = h.id
     WHERE h.id = $1 AND h.deleted_at IS NULL`,
    [hotelId]
  );
  if (rows.length === 0) throw new AppError(404, 'Hotel not found');
  return rows[0];
}

async function insertResEvent(client, reservationId, hotelId, eventType, actorId, data = {}) {
  await client.query(
    `INSERT INTO reservation_events (reservation_id, hotel_id, event_type, actor_id, data)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [reservationId, hotelId, eventType, actorId ?? null, JSON.stringify(data)]
  );
}

export async function getArrivals(hotelId, date) {
  const hotel = await getHotelAndSettings({ query }, hotelId);
  const targetDate = date ?? getHotelLocalDate(hotel.timezone);

  const { rows } = await query(
    `SELECT rr.id AS reservation_room_id, rr.reservation_id, r.confirmation_no,
            r.contact_name, r.guest_id, r.status AS reservation_status,
            rr.room_type_id, rt.code AS room_type_code, rt.name AS room_type_name,
            rr.assigned_room_id, rm.room_number AS assigned_room_number,
            rm.housekeeping_status,
            rr.check_in::text AS check_in, rr.check_out::text AS check_out,
            rr.adults, rr.children, rr.status
     FROM reservation_rooms rr
     JOIN reservations r ON r.id = rr.reservation_id
     JOIN room_types rt ON rt.id = rr.room_type_id
     LEFT JOIN rooms rm ON rm.id = rr.assigned_room_id
     WHERE rr.hotel_id = $1
       AND rr.check_in = $2::date
       AND rr.status = 'confirmed'
       AND r.status = 'confirmed'
     ORDER BY r.contact_name ASC
     LIMIT 200`,
    [hotelId, targetDate]
  );
  return { date: targetDate, data: rows };
}

export async function getDepartures(hotelId, date) {
  const hotel = await getHotelAndSettings({ query }, hotelId);
  const targetDate = date ?? getHotelLocalDate(hotel.timezone);

  const { rows } = await query(
    `SELECT s.id AS stay_id, s.reservation_id, s.reservation_room_id,
            r.confirmation_no, r.contact_name, r.guest_id,
            s.room_id, rm.room_number, rm.housekeeping_status,
            s.actual_check_in, s.expected_check_out::text AS expected_check_out
     FROM stays s
     JOIN reservations r ON r.id = s.reservation_id
     JOIN rooms rm ON rm.id = s.room_id
     WHERE s.hotel_id = $1
       AND s.status = 'in_house'
       AND s.expected_check_out = $2::date
     ORDER BY rm.room_number ASC
     LIMIT 200`,
    [hotelId, targetDate]
  );
  return { date: targetDate, data: rows };
}

export async function getInHouse(hotelId) {
  const { rows } = await query(
    `SELECT s.id AS stay_id, s.reservation_id, s.reservation_room_id,
            r.confirmation_no, r.contact_name, r.guest_id,
            s.room_id, rm.room_number, rm.housekeeping_status,
            rt.code AS room_type_code, rt.name AS room_type_name,
            s.actual_check_in, s.expected_check_out::text AS expected_check_out
     FROM stays s
     JOIN reservations r ON r.id = s.reservation_id
     JOIN rooms rm ON rm.id = s.room_id
     JOIN room_types rt ON rt.id = rm.room_type_id
     WHERE s.hotel_id = $1 AND s.status = 'in_house'
     ORDER BY rm.room_number ASC
     LIMIT 500`,
    [hotelId]
  );
  return rows;
}

export async function getRoomRack(hotelId) {
  const cacheKey = `hotel:${hotelId}:roomrack`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const hotel = await getHotelAndSettings({ query }, hotelId);
  const today = getHotelLocalDate(hotel.timezone);

  const { rows } = await query(
    `SELECT rm.id AS room_id, rm.room_number, rm.status AS room_status,
            rm.housekeeping_status,
            rm.room_type_id, rt.code AS room_type_code, rt.name AS room_type_name,
            rm.floor_id, f.floor_number, f.name AS floor_name,
            s.id AS stay_id, s.expected_check_out::text AS expected_check_out,
            sr.contact_name AS guest_name, sr.confirmation_no AS stay_confirmation_no,
            arr.id AS arrival_reservation_room_id,
            ar.contact_name AS arrival_guest_name, ar.confirmation_no AS arrival_confirmation_no
     FROM rooms rm
     JOIN room_types rt ON rt.id = rm.room_type_id
     LEFT JOIN floors f ON f.id = rm.floor_id
     LEFT JOIN stays s ON s.room_id = rm.id AND s.status = 'in_house'
     LEFT JOIN reservations sr ON sr.id = s.reservation_id
     LEFT JOIN reservation_rooms arr
       ON arr.assigned_room_id = rm.id
      AND arr.check_in = $2::date
      AND arr.status = 'confirmed'
     LEFT JOIN reservations ar ON ar.id = arr.reservation_id
     WHERE rm.hotel_id = $1 AND rm.deleted_at IS NULL
     ORDER BY f.floor_number NULLS FIRST, rm.room_number ASC
     LIMIT 1000`,
    [hotelId, today]
  );

  const payload = { date: today, data: rows };
  cache.set(cacheKey, payload, 10_000);
  return payload;
}

export async function getAvailableRoomsForCheckIn(hotelId, reservationRoomId, includeUpgrades = false) {
  const hotel = await getHotelAndSettings({ query }, hotelId);
  const { rows: rrRows } = await query(
    `SELECT id, room_type_id, check_in::text AS check_in, check_out::text AS check_out
     FROM reservation_rooms
     WHERE id = $1 AND hotel_id = $2`,
    [reservationRoomId, hotelId]
  );
  const rr = rrRows[0];
  if (!rr) throw new AppError(404, 'Reservation room not found');

  const blockDirty = Boolean(hotel.settings?.block_dirty_room_check_in);

  const { rows } = await query(
    `SELECT rm.id, rm.room_number, rm.room_type_id, rt.code AS room_type_code, rt.name AS room_type_name,
            rm.floor_id, rm.housekeeping_status
     FROM rooms rm
     JOIN room_types rt ON rt.id = rm.room_type_id
     WHERE rm.hotel_id = $1
       AND rm.deleted_at IS NULL
       AND rm.status = 'active'
       AND ($2::boolean OR rm.room_type_id = $3::uuid)
       AND ($4::boolean = FALSE OR rm.housekeeping_status IN ('clean', 'inspected'))
       AND NOT EXISTS (
         SELECT 1 FROM stays s WHERE s.room_id = rm.id AND s.status = 'in_house'
       )
       AND NOT EXISTS (
         SELECT 1 FROM reservation_rooms other
         WHERE other.assigned_room_id = rm.id
           AND other.id <> $5::uuid
           AND other.status IN ('confirmed', 'checked_in')
           AND daterange(other.check_in, other.check_out) && daterange($6::date, $7::date)
       )
     ORDER BY (rm.room_type_id = $3::uuid) DESC, rm.room_number ASC`,
    [hotelId, includeUpgrades, rr.room_type_id, blockDirty, rr.id, rr.check_in, rr.check_out]
  );

  return rows;
}

export async function checkIn(hotelId, data, actor) {
  let result;
  try {
    result = await tx(async (client) => {
      const hotel = await getHotelAndSettings(client, hotelId);
      const today = getHotelLocalDate(hotel.timezone);
      const settings = hotel.settings ?? {};

      const { rows: rrRows } = await client.query(
        `SELECT rr.id, rr.reservation_id, rr.room_type_id, rr.rate_plan_id,
                rr.check_in::text AS check_in, rr.check_out::text AS check_out,
                rr.assigned_room_id, rr.status, rr.total_amount,
                r.status AS reservation_status, r.guest_id, r.confirmation_no
         FROM reservation_rooms rr
         JOIN reservations r ON r.id = rr.reservation_id
         WHERE rr.id = $1 AND rr.hotel_id = $2
         FOR UPDATE OF rr, r`,
        [data.reservation_room_id, hotelId]
      );
      const rr = rrRows[0];
      if (!rr) throw new AppError(404, 'Reservation room not found');

      // Idempotent check-in: return existing stay if already checked in.
      if (rr.status === 'checked_in') {
        const { rows: existingStay } = await client.query(
          `SELECT * FROM stays WHERE reservation_room_id = $1`,
          [rr.id]
        );
        if (existingStay[0]) {
          return { stay: existingStay[0], idempotent: true, warnings: [], alertNotes: [], keys: [] };
        }
      }

      if (rr.reservation_status !== 'confirmed' || rr.status !== 'confirmed') {
        throw new AppError(409, `Cannot check in reservation with status '${rr.reservation_status}'`);
      }

      if (rr.check_in > today && !data.allow_early_check_in && !settings.allow_early_check_in) {
        throw new AppError(409, `Arrival date is ${rr.check_in}; early check-in is not enabled`);
      }

      const warnings = [];
      let alertNotes = [];
      if (rr.guest_id) {
        const { rows: guestRows } = await client.query(
          `SELECT id, is_blacklisted, blacklist_reason FROM guests WHERE id = $1`,
          [rr.guest_id]
        );
        const guest = guestRows[0];
        if (guest?.is_blacklisted) {
          if (settings.block_blacklisted_guests && !data.override_blacklist) {
            throw new AppError(409, 'Guest is blacklisted; override required');
          }
          warnings.push(`Guest is blacklisted${guest.blacklist_reason ? `: ${guest.blacklist_reason}` : ''}`);
        }

        if (settings.require_id_for_adults) {
          const { rows: docs } = await client.query(
            `SELECT id, expiry_date::text AS expiry_date
             FROM guest_documents
             WHERE guest_id = $1 AND deleted_at IS NULL`,
            [rr.guest_id]
          );
          if (docs.length === 0) {
            throw new AppError(409, 'A valid guest ID document is required before check-in');
          }
          if (docs.every((d) => d.expiry_date && d.expiry_date < rr.check_out)) {
            throw new AppError(409, 'Guest ID document expires before departure date');
          }
        }

        const { rows: notes } = await client.query(
          `SELECT id, note FROM guest_notes WHERE guest_id = $1 AND is_alert = TRUE ORDER BY created_at DESC`,
          [rr.guest_id]
        );
        alertNotes = notes;
      }

      const targetRoomId = data.room_id ?? rr.assigned_room_id;
      if (!targetRoomId) {
        throw new AppError(400, 'room_id is required when no room is assigned');
      }

      const { rows: roomRows } = await client.query(
        `SELECT id, room_type_id, room_number, status, housekeeping_status
         FROM rooms
         WHERE id = $1 AND hotel_id = $2 AND deleted_at IS NULL
         FOR UPDATE`,
        [targetRoomId, hotelId]
      );
      const room = roomRows[0];
      if (!room) throw new AppError(404, 'Room not found in this hotel');
      if (room.status !== 'active') {
        throw new AppError(409, `Room ${room.room_number} is not active (${room.status})`);
      }

      const isUpgrade = room.room_type_id !== rr.room_type_id;
      if (isUpgrade && !data.allow_upgrade) {
        throw new AppError(400, 'Room type does not match booked room type');
      }

      if (settings.block_dirty_room_check_in && room.housekeeping_status === 'dirty') {
        throw new AppError(409, `Room ${room.room_number} is dirty and cannot be checked in`);
      }

      const { rows: stayRows } = await client.query(
        `INSERT INTO stays (
           hotel_id, reservation_id, reservation_room_id, room_id,
           status, expected_check_out, registration_data,
           registration_signed_at, checked_in_by
         )
         VALUES ($1, $2, $3, $4, 'in_house', $5::date, $6::jsonb, $7, $8)
         RETURNING id, hotel_id, reservation_id, reservation_room_id, room_id,
                   status, actual_check_in, expected_check_out::text AS expected_check_out,
                   is_early_departure, checked_in_by, created_at`,
        [
          hotelId,
          rr.reservation_id,
          rr.id,
          room.id,
          rr.check_out,
          data.registration_data ? JSON.stringify(data.registration_data) : null,
          data.registration_data ? new Date() : null,
          actor.id,
        ]
      );
      const stay = stayRows[0];

      await client.query(
        `UPDATE reservation_rooms SET status = 'checked_in', assigned_room_id = $2 WHERE id = $1`,
        [rr.id, room.id]
      );

      await client.query(
        `UPDATE reservations
         SET status = 'checked_in', version = version + 1, updated_at = NOW()
         WHERE id = $1 AND NOT EXISTS (
           SELECT 1 FROM reservation_rooms
           WHERE reservation_id = $1 AND status = 'confirmed'
         )`,
        [rr.reservation_id]
      );

      const keys = [];
      for (let i = 0; i < data.issue_keys; i += 1) {
        const { rows: kRows } = await client.query(
          `INSERT INTO key_cards (hotel_id, stay_id, room_id, card_ref, status, issued_by)
           VALUES ($1, $2, $3, $4, 'active', $5)
           RETURNING id, stay_id, room_id, card_ref, status, issued_at`,
          [hotelId, stay.id, room.id, `KEY-${i + 1}`, actor.id]
        );
        keys.push(kRows[0]);
      }

      await insertResEvent(client, rr.reservation_id, hotelId, isUpgrade ? 'checked_in_upgraded' : 'checked_in', actor.id, {
        stay_id: stay.id,
        room_id: room.id,
        room_number: room.room_number,
        warnings,
      });

      await enqueueOutboxEvent(client, {
        hotelId,
        eventType: 'stay.checked_in',
        payload: { stay_id: stay.id, reservation_id: rr.reservation_id, room_id: room.id },
      });

      return { stay, idempotent: false, warnings, alertNotes, keys };
    });
  } catch (err) {
    if (err?.code === '23505' && err.constraint === 'stays_one_in_house_per_room') {
      throw new AppError(409, 'Room is already occupied by an in-house stay');
    }
    if (err?.code === '23P01') {
      throw new AppError(409, 'Room is already assigned for overlapping dates');
    }
    throw err;
  }

  invalidateHotelCache(hotelId);
  if (!result.idempotent) {
    await writeAuditLog({
      actorId: actor.id,
      action: 'stay.check_in',
      entity: 'stay',
      entityId: result.stay.id,
      hotelId,
      meta: { room_id: result.stay.room_id, keys_issued: result.keys.length },
    });
  }
  return result;
}

export async function walkIn(hotelId, data, actor) {
  const hotel = await getHotelAndSettings({ query }, hotelId);
  const today = getHotelLocalDate(hotel.timezone);
  if (data.check_out <= today) {
    throw new AppError(400, 'check_out must be after today in the hotel time zone');
  }

  const { reservation } = await createReservation(
    hotelId,
    {
      source: 'walk_in',
      guest_id: data.guest_id ?? null,
      contact_name: data.contact_name,
      contact_email: data.contact_email ?? null,
      contact_phone: data.contact_phone ?? null,
      promo_code: data.promo_code ?? null,
      status: 'confirmed',
      rooms: [
        {
          room_type_id: data.room_type_id,
          rate_plan_id: data.rate_plan_id,
          check_in: today,
          check_out: data.check_out,
          adults: data.adults,
          children: data.children,
          package_ids: data.package_ids,
        },
      ],
    },
    actor
  );

  const rrId = reservation.rooms[0].id;
  try {
    const checkInResult = await checkIn(
      hotelId,
      {
        reservation_room_id: rrId,
        room_id: data.room_id,
        allow_early_check_in: true,
        registration_data: data.registration_data,
        issue_keys: data.issue_keys,
      },
      actor
    );
    return { reservation, stay: checkInResult.stay, keys: checkInResult.keys, checkInFailed: false };
  } catch (err) {
    return { reservation, stay: null, checkInFailed: true, checkInError: err.message };
  }
}

export async function getStayById(hotelId, stayId) {
  const { rows } = await query(
    `SELECT s.id, s.hotel_id, s.reservation_id, s.reservation_room_id,
            s.room_id, rm.room_number, rm.housekeeping_status,
            s.status, s.actual_check_in, s.expected_check_out::text AS expected_check_out,
            s.actual_check_out, s.is_early_departure, s.registration_data,
            s.checked_in_by, s.checked_out_by, s.created_at,
            r.confirmation_no, r.contact_name, r.guest_id
     FROM stays s
     JOIN rooms rm ON rm.id = s.room_id
     JOIN reservations r ON r.id = s.reservation_id
     WHERE s.id = $1 AND s.hotel_id = $2`,
    [stayId, hotelId]
  );
  if (rows.length === 0) throw new AppError(404, 'Stay not found');

  const [keysRes, movesRes] = await Promise.all([
    query(`SELECT id, card_ref, status, issued_at, revoked_at FROM key_cards WHERE stay_id = $1 ORDER BY issued_at DESC`, [stayId]),
    query(`SELECT id, from_room_id, to_room_id, reason, move_type, rate_adjustment, moved_by, moved_at FROM room_moves WHERE stay_id = $1 ORDER BY moved_at DESC`, [stayId]),
  ]);

  return { ...rows[0], key_cards: keysRes.rows, room_moves: movesRes.rows };
}

export async function checkOut(hotelId, stayId, data, actor) {
  const result = await tx(async (client) => {
    const hotel = await getHotelAndSettings(client, hotelId);
    const today = getHotelLocalDate(hotel.timezone);
    const settings = hotel.settings ?? {};

    const { rows: stayRows } = await client.query(
      `SELECT s.*, r.guest_id, r.confirmation_no, rr.total_amount, rr.check_in::text AS check_in
       FROM stays s
       JOIN reservations r ON r.id = s.reservation_id
       JOIN reservation_rooms rr ON rr.id = s.reservation_room_id
       WHERE s.id = $1 AND s.hotel_id = $2
       FOR UPDATE OF s`,
      [stayId, hotelId]
    );
    const stay = stayRows[0];
    if (!stay) throw new AppError(404, 'Stay not found');
    if (stay.status !== 'in_house') {
      throw new AppError(409, 'Stay is already checked out');
    }

    const balance = await getStayBalanceStub(client, stayId);
    if (settings.require_zero_balance_check_out && balance > 0) {
      if (!data.override_balance || !data.override_reason) {
        throw new AppError(409, `Unsettled balance (${balance}) blocks check-out unless overridden with a reason`);
      }
    }

    const { rows: updatedRows } = await client.query(
      `UPDATE stays
       SET status = 'checked_out', actual_check_out = NOW(), checked_out_by = $2
       WHERE id = $1
       RETURNING id, hotel_id, reservation_id, reservation_room_id, room_id,
                 status, actual_check_in, expected_check_out::text AS expected_check_out,
                 actual_check_out, is_early_departure, checked_out_by`,
      [stayId, actor.id]
    );

    await client.query(
      `UPDATE key_cards SET status = 'revoked', revoked_at = NOW()
       WHERE stay_id = $1 AND status = 'active'`,
      [stayId]
    );

    await changeRoomHousekeepingStatus(client, hotelId, stay.room_id, 'dirty', {
      changedBy: actor.id,
    });

    await client.query(
      `UPDATE reservation_rooms SET status = 'checked_out' WHERE id = $1`,
      [stay.reservation_room_id]
    );

    await client.query(
      `UPDATE reservations
       SET status = 'checked_out', version = version + 1, updated_at = NOW()
       WHERE id = $1 AND NOT EXISTS (
         SELECT 1 FROM reservation_rooms
         WHERE reservation_id = $1 AND status IN ('confirmed', 'checked_in')
       )`,
      [stay.reservation_id]
    );

    // Update guest stay history & award loyalty points after checkout.
    if (stay.guest_id) {
      const spend = Number(stay.total_amount ?? 0);
      await client.query(
        `INSERT INTO guest_hotel_links (guest_id, hotel_id, first_stay_date, last_stay_date, stay_count, total_spend)
         VALUES ($1, $2, $3::date, $4::date, 1, $5)
         ON CONFLICT (guest_id, hotel_id) DO UPDATE SET
           first_stay_date = LEAST(COALESCE(guest_hotel_links.first_stay_date, EXCLUDED.first_stay_date), EXCLUDED.first_stay_date),
           last_stay_date = GREATEST(COALESCE(guest_hotel_links.last_stay_date, EXCLUDED.last_stay_date), EXCLUDED.last_stay_date),
           stay_count = guest_hotel_links.stay_count + 1,
           total_spend = guest_hotel_links.total_spend + EXCLUDED.total_spend`,
        [stay.guest_id, hotelId, stay.check_in, today, spend]
      );

      const basePoints = Math.floor(spend / 100);
      if (basePoints > 0) {
        await earnPointsInTx(client, {
          guestId: stay.guest_id,
          hotelId,
          points: basePoints,
          referenceType: 'stay',
          referenceId: stayId,
          note: `Stay ${stay.confirmation_no}`,
          actorId: actor.id,
        });
      }
    }

    await insertResEvent(client, stay.reservation_id, hotelId, 'checked_out', actor.id, {
      stay_id: stayId,
      balance,
      override_balance: data.override_balance,
      override_reason: data.override_reason ?? null,
    });

    await enqueueOutboxEvent(client, {
      hotelId,
      eventType: 'stay.checked_out',
      payload: { stay_id: stayId, reservation_id: stay.reservation_id, room_id: stay.room_id, guest_id: stay.guest_id },
    });

    return { stay: updatedRows[0], balance };
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'stay.check_out',
    entity: 'stay',
    entityId: stayId,
    hotelId,
    meta: { override_balance: data.override_balance, override_reason: data.override_reason ?? null },
  });
  return result.stay;
}

export async function moveRoom(hotelId, stayId, data, actor) {
  let result;
  try {
    result = await tx(async (client) => {
      const hotel = await getHotelAndSettings(client, hotelId);
      const today = getHotelLocalDate(hotel.timezone);

      const { rows: stayRows } = await client.query(
        `SELECT s.*, rr.room_type_id AS booked_room_type_id
         FROM stays s
         JOIN reservation_rooms rr ON rr.id = s.reservation_room_id
         WHERE s.id = $1 AND s.hotel_id = $2
         FOR UPDATE OF s`,
        [stayId, hotelId]
      );
      const stay = stayRows[0];
      if (!stay) throw new AppError(404, 'Stay not found');
      if (stay.status !== 'in_house') throw new AppError(409, 'Only in-house stays can move rooms');
      if (stay.room_id === data.to_room_id) throw new AppError(400, 'Target room must be different from current room');

      const { rows: targetRows } = await client.query(
        `SELECT id, room_type_id, room_number, status, housekeeping_status
         FROM rooms
         WHERE id = $1 AND hotel_id = $2 AND deleted_at IS NULL
         FOR UPDATE`,
        [data.to_room_id, hotelId]
      );
      const target = targetRows[0];
      if (!target) throw new AppError(404, 'Target room not found in this hotel');
      if (target.status !== 'active') throw new AppError(409, `Target room ${target.room_number} is not active`);
      if (hotel.settings?.block_dirty_room_check_in && target.housekeeping_status === 'dirty') {
        throw new AppError(409, `Target room ${target.room_number} is dirty`);
      }

      if (target.room_type_id !== stay.booked_room_type_id && stay.expected_check_out > today) {
        const fromDate = today;
        await releaseInventory(client, hotelId, stay.booked_room_type_id, fromDate, stay.expected_check_out.toISOString ? stay.expected_check_out.toISOString().slice(0, 10) : String(stay.expected_check_out).slice(0, 10), 1);
        await takeInventory(client, hotelId, target.room_type_id, fromDate, stay.expected_check_out.toISOString ? stay.expected_check_out.toISOString().slice(0, 10) : String(stay.expected_check_out).slice(0, 10), 1);
      }

      await client.query(`UPDATE stays SET room_id = $2 WHERE id = $1`, [stayId, target.id]);
      await client.query(
        `UPDATE reservation_rooms SET assigned_room_id = $2, room_type_id = $3 WHERE id = $1`,
        [stay.reservation_room_id, target.id, target.room_type_id]
      );

      await client.query(
        `UPDATE key_cards SET status = 'revoked', revoked_at = NOW()
         WHERE stay_id = $1 AND status = 'active'`,
        [stayId]
      );

      const newKeys = [];
      for (let i = 0; i < data.issue_keys; i += 1) {
        const { rows: kRows } = await client.query(
          `INSERT INTO key_cards (hotel_id, stay_id, room_id, card_ref, status, issued_by)
           VALUES ($1, $2, $3, $4, 'active', $5)
           RETURNING id, stay_id, room_id, card_ref, status, issued_at`,
          [hotelId, stayId, target.id, `MOVE-${i + 1}`, actor.id]
        );
        newKeys.push(kRows[0]);
      }

      await changeRoomHousekeepingStatus(client, hotelId, stay.room_id, 'dirty', {
        changedBy: actor.id,
      });

      const { rows: moveRows } = await client.query(
        `INSERT INTO room_moves (
           stay_id, hotel_id, from_room_id, to_room_id,
           reason, move_type, rate_adjustment, moved_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING *`,
        [stayId, hotelId, stay.room_id, target.id, data.reason, data.move_type, data.rate_adjustment, actor.id]
      );

      await insertResEvent(client, stay.reservation_id, hotelId, 'room_moved', actor.id, {
        stay_id: stayId,
        from_room_id: stay.room_id,
        to_room_id: target.id,
        reason: data.reason,
        move_type: data.move_type,
        rate_adjustment: data.rate_adjustment,
      });

      await enqueueOutboxEvent(client, {
        hotelId,
        eventType: 'stay.room_moved',
        payload: { stay_id: stayId, from_room_id: stay.room_id, to_room_id: target.id },
      });

      return { move: moveRows[0], keys: newKeys };
    });
  } catch (err) {
    if (err?.code === '23505' && err.constraint === 'stays_one_in_house_per_room') {
      throw new AppError(409, 'Target room is already occupied');
    }
    if (err?.code === '23P01') {
      throw new AppError(409, 'Target room is already assigned for overlapping dates');
    }
    throw err;
  }

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'stay.room_moved',
    entity: 'stay',
    entityId: stayId,
    hotelId,
    meta: { move_type: data.move_type, to_room_id: data.to_room_id, reason: data.reason },
  });
  return result;
}

export async function extendStay(hotelId, stayId, { new_check_out }, actor) {
  const result = await tx(async (client) => {
    const { rows: stayRows } = await client.query(
      `SELECT s.id, s.reservation_id, s.reservation_room_id, s.room_id, s.status,
              s.expected_check_out::text AS expected_check_out,
              rr.room_type_id, rr.rate_plan_id, rr.adults, rr.children, rr.total_amount
       FROM stays s
       JOIN reservation_rooms rr ON rr.id = s.reservation_room_id
       WHERE s.id = $1 AND s.hotel_id = $2
       FOR UPDATE OF s`,
      [stayId, hotelId]
    );
    const stay = stayRows[0];
    if (!stay) throw new AppError(404, 'Stay not found');
    if (stay.status !== 'in_house') throw new AppError(409, 'Only in-house stays can be extended');
    if (new_check_out <= stay.expected_check_out) {
      throw new AppError(400, 'new_check_out must be after current expected_check_out');
    }

    const extraQuote = await calculateQuote(
      hotelId,
      {
        room_type_id: stay.room_type_id,
        rate_plan_id: stay.rate_plan_id,
        check_in: stay.expected_check_out,
        check_out: new_check_out,
        adults: stay.adults,
        children: stay.children,
        rooms: 1,
      },
      client,
      { ignorePastDate: true }
    );
    if (!extraQuote.is_sellable) {
      throw new AppError(409, extraQuote.restrictions.join('; '));
    }

    await takeInventory(client, hotelId, stay.room_type_id, stay.expected_check_out, new_check_out, 1);

    await client.query(
      `INSERT INTO reservation_nights (reservation_room_id, stay_date, base_rate, extras, discount, tax)
       SELECT $1, d::date, b, e, disc, t
       FROM unnest($2::text[], $3::numeric[], $4::numeric[], $5::numeric[], $6::numeric[]) AS x(d, b, e, disc, t)`,
      [
        stay.reservation_room_id,
        extraQuote.per_night.map((n) => n.stay_date),
        extraQuote.per_night.map((n) => n.base_rate),
        extraQuote.per_night.map((n) => n.extras),
        extraQuote.per_night.map((n) => n.discount),
        extraQuote.per_night.map((n) => n.tax),
      ]
    );

    const newTotal = round2(Number(stay.total_amount) + extraQuote.total_amount);
    await client.query(`UPDATE stays SET expected_check_out = $2::date WHERE id = $1`, [stayId, new_check_out]);
    await client.query(
      `UPDATE reservation_rooms SET check_out = $2::date, total_amount = $3 WHERE id = $1`,
      [stay.reservation_room_id, new_check_out, newTotal]
    );

    await insertResEvent(client, stay.reservation_id, hotelId, 'extended', actor.id, {
      stay_id: stayId,
      from: stay.expected_check_out,
      to: new_check_out,
      added_amount: extraQuote.total_amount,
    });

    return { stay_id: stayId, expected_check_out: new_check_out, added_amount: extraQuote.total_amount, new_total: newTotal };
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'stay.extend',
    entity: 'stay',
    entityId: stayId,
    hotelId,
    meta: result,
  });
  return result;
}

export async function shortenStay(hotelId, stayId, { new_check_out, reason }, actor) {
  const result = await tx(async (client) => {
    const hotel = await getHotelAndSettings(client, hotelId);
    const today = getHotelLocalDate(hotel.timezone);

    const { rows: stayRows } = await client.query(
      `SELECT s.id, s.reservation_id, s.reservation_room_id, s.room_id, s.status,
              s.expected_check_out::text AS expected_check_out,
              rr.room_type_id, rr.rate_plan_id, rr.total_amount,
              cp.rules AS policy_rules
       FROM stays s
       JOIN reservation_rooms rr ON rr.id = s.reservation_room_id
       JOIN rate_plans rp ON rp.id = rr.rate_plan_id
       LEFT JOIN cancellation_policies cp ON cp.id = rp.cancellation_policy_id
       WHERE s.id = $1 AND s.hotel_id = $2
       FOR UPDATE OF s`,
      [stayId, hotelId]
    );
    const stay = stayRows[0];
    if (!stay) throw new AppError(404, 'Stay not found');
    if (stay.status !== 'in_house') throw new AppError(409, 'Only in-house stays can be shortened');
    if (new_check_out >= stay.expected_check_out) {
      throw new AppError(400, 'new_check_out must be before current expected_check_out');
    }
    if (new_check_out < today) {
      throw new AppError(400, 'new_check_out cannot be in the past');
    }

    await releaseInventory(client, hotelId, stay.room_type_id, new_check_out, stay.expected_check_out, 1);
    await client.query(
      `DELETE FROM reservation_nights WHERE reservation_room_id = $1 AND stay_date >= $2::date`,
      [stay.reservation_room_id, new_check_out]
    );

    const penalty = evaluateCancellationPenalty(stay.policy_rules, {
      checkInDate: new_check_out,
      checkInTime: hotel.check_in_time,
      timezone: hotel.timezone,
      firstNightAmount: Number(stay.total_amount),
      totalAmount: Number(stay.total_amount),
    });

    await client.query(
      `UPDATE stays SET expected_check_out = $2::date, is_early_departure = TRUE WHERE id = $1`,
      [stayId, new_check_out]
    );
    await client.query(
      `UPDATE reservation_rooms SET check_out = $2::date WHERE id = $1`,
      [stay.reservation_room_id, new_check_out]
    );

    await insertResEvent(client, stay.reservation_id, hotelId, 'early_departure_updated', actor.id, {
      stay_id: stayId,
      from: stay.expected_check_out,
      to: new_check_out,
      reason: reason ?? null,
      early_departure_fee: penalty.fee,
    });

    return { stay_id: stayId, expected_check_out: new_check_out, is_early_departure: true, early_departure_fee: penalty.fee };
  });

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'stay.shorten',
    entity: 'stay',
    entityId: stayId,
    hotelId,
    meta: result,
  });
  return result;
}

export async function listStayKeys(hotelId, stayId) {
  const { rows } = await query(
    `SELECT id, hotel_id, stay_id, room_id, card_ref, status, issued_by, issued_at, expires_at, revoked_at
     FROM key_cards
     WHERE hotel_id = $1 AND stay_id = $2
     ORDER BY issued_at DESC`,
    [hotelId, stayId]
  );
  return rows;
}

export async function issueStayKeys(hotelId, stayId, { card_ref, count = 1 }, actor) {
  const { rows: stayRows } = await query(
    `SELECT id, room_id, status FROM stays WHERE id = $1 AND hotel_id = $2`,
    [stayId, hotelId]
  );
  const stay = stayRows[0];
  if (!stay) throw new AppError(404, 'Stay not found');
  if (stay.status !== 'in_house') throw new AppError(409, 'Can only issue keys for in-house stays');

  const keys = [];
  for (let i = 0; i < count; i += 1) {
    const { rows } = await query(
      `INSERT INTO key_cards (hotel_id, stay_id, room_id, card_ref, status, issued_by)
       VALUES ($1, $2, $3, $4, 'active', $5)
       RETURNING id, stay_id, room_id, card_ref, status, issued_at`,
      [hotelId, stayId, stay.room_id, card_ref ? `${card_ref}-${i + 1}` : `KEY-${i + 1}`, actor.id]
    );
    keys.push(rows[0]);
  }

  await writeAuditLog({
    actorId: actor.id,
    action: 'key_card.issue',
    entity: 'key_card',
    entityId: stayId,
    hotelId,
    meta: { count },
  });
  return keys;
}

export async function revokeKeyCard(hotelId, keyId, status, actor) {
  const { rows } = await query(
    `UPDATE key_cards
     SET status = $3, revoked_at = NOW()
     WHERE id = $1 AND hotel_id = $2 AND status = 'active'
     RETURNING id, stay_id, room_id, card_ref, status, revoked_at`,
    [keyId, hotelId, status]
  );
  if (rows.length === 0) throw new AppError(404, 'Active key card not found');

  await writeAuditLog({
    actorId: actor.id,
    action: 'key_card.revoke',
    entity: 'key_card',
    entityId: keyId,
    hotelId,
    meta: { status },
  });
  return rows[0];
}

export async function listGuestRequests(hotelId, { status, category } = {}) {
  const conditions = ['hotel_id = $1'];
  const params = [hotelId];
  if (status) {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }
  if (category) {
    params.push(category);
    conditions.push(`category = $${params.length}`);
  }
  const { rows } = await query(
    `SELECT * FROM guest_requests WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC LIMIT 200`,
    params
  );
  return rows;
}

export async function createGuestRequest(hotelId, data, actor) {
  const request = await tx(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO guest_requests (
         hotel_id, stay_id, room_id, guest_id, category, description,
         priority, assigned_to, due_at, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING *`,
      [
        hotelId,
        data.stay_id ?? null,
        data.room_id ?? null,
        data.guest_id ?? null,
        data.category,
        data.description,
        data.priority,
        data.assigned_to ?? null,
        data.due_at ?? null,
        actor.id,
      ]
    );
    const row = rows[0];
    if (row.category === 'housekeeping' || row.category === 'maintenance') {
      await enqueueOutboxEvent(client, {
        hotelId,
        eventType: `${row.category}.request_created`,
        payload: { guest_request_id: row.id, room_id: row.room_id, priority: row.priority },
      });
    }
    return row;
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'guest_request.create',
    entity: 'guest_request',
    entityId: request.id,
    hotelId,
    meta: { category: request.category, priority: request.priority },
  });
  return request;
}

export async function updateGuestRequest(hotelId, id, data, actor) {
  const { rows: existingRows } = await query(
    `SELECT * FROM guest_requests WHERE id = $1 AND hotel_id = $2`,
    [id, hotelId]
  );
  const existing = existingRows[0];
  if (!existing) throw new AppError(404, 'Guest request not found');

  const nextStatus = data.status ?? existing.status;
  const completed = nextStatus === 'done' && existing.status !== 'done';

  const { rows } = await query(
    `UPDATE guest_requests
     SET status = $3,
         priority = $4,
         assigned_to = $5,
         description = $6,
         due_at = $7,
         completed_at = CASE WHEN $8::boolean THEN NOW() ELSE completed_at END
     WHERE id = $1 AND hotel_id = $2
     RETURNING *`,
    [
      id,
      hotelId,
      nextStatus,
      data.priority ?? existing.priority,
      data.assigned_to !== undefined ? data.assigned_to : existing.assigned_to,
      data.description ?? existing.description,
      data.due_at !== undefined ? data.due_at : existing.due_at,
      completed,
    ]
  );

  await writeAuditLog({
    actorId: actor.id,
    action: 'guest_request.update',
    entity: 'guest_request',
    entityId: id,
    hotelId,
    meta: { status: nextStatus },
  });
  return rows[0];
}

export async function deleteGuestRequest(hotelId, id, actor) {
  const { rowCount } = await query(
    `DELETE FROM guest_requests WHERE id = $1 AND hotel_id = $2`,
    [id, hotelId]
  );
  if (rowCount === 0) throw new AppError(404, 'Guest request not found');

  await writeAuditLog({
    actorId: actor.id,
    action: 'guest_request.delete',
    entity: 'guest_request',
    entityId: id,
    hotelId,
  });
}

export async function listHandoverNotes(hotelId) {
  const { rows } = await query(
    `SELECT id, hotel_id, note, priority, acknowledged_by, acknowledged_at, created_by, created_at
     FROM handover_notes
     WHERE hotel_id = $1
     ORDER BY created_at DESC
     LIMIT 100`,
    [hotelId]
  );
  return rows;
}

export async function createHandoverNote(hotelId, data, actor) {
  const { rows } = await query(
    `INSERT INTO handover_notes (hotel_id, note, priority, created_by)
     VALUES ($1, $2, $3, $4)
     RETURNING id, hotel_id, note, priority, acknowledged_by, acknowledged_at, created_by, created_at`,
    [hotelId, data.note, data.priority, actor.id]
  );

  await writeAuditLog({
    actorId: actor.id,
    action: 'handover_note.create',
    entity: 'handover_note',
    entityId: rows[0].id,
    hotelId,
    meta: { priority: data.priority },
  });
  return rows[0];
}

export async function acknowledgeHandoverNote(hotelId, id, actor) {
  const { rows } = await query(
    `UPDATE handover_notes
     SET acknowledged_by = $3, acknowledged_at = NOW()
     WHERE id = $1 AND hotel_id = $2
     RETURNING id, hotel_id, note, priority, acknowledged_by, acknowledged_at, created_by, created_at`,
    [id, hotelId, actor.id]
  );
  if (rows.length === 0) throw new AppError(404, 'Handover note not found');

  await writeAuditLog({
    actorId: actor.id,
    action: 'handover_note.acknowledge',
    entity: 'handover_note',
    entityId: id,
    hotelId,
  });
  return rows[0];
}
