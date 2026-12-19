import crypto from 'node:crypto';
import { z } from 'zod';
import { isValidDate } from '../../common/validation.js';
import { normalizeEmail, normalizePhoneE164 } from '../../common/normalize.js';
import { getHotelLocalDate } from '../../common/dates.js';
import { createReservation } from '../reservations/reservations.service.js';

const dateStr = z.string().refine(isValidDate, { message: 'Invalid date (YYYY-MM-DD)' });

export const IMPORTERS = {
  room_types: {
    columns: ['external_id', 'code', 'name', 'base_occupancy', 'max_adults', 'max_children', 'max_occupancy'],
    example: { external_id: 'RT-1', code: 'DLX', name: 'Deluxe Room', base_occupancy: 2, max_adults: 2, max_children: 1, max_occupancy: 3 },
    schema: z.object({
      external_id: z.string().trim().min(1).max(120).optional(),
      code: z.string().trim().min(1).max(30).transform((s) => s.toUpperCase()),
      name: z.string().trim().min(1).max(120),
      base_occupancy: z.coerce.number().int().min(1).max(20).default(2),
      max_adults: z.coerce.number().int().min(1).max(20).default(2),
      max_children: z.coerce.number().int().min(0).max(20).default(0),
      max_occupancy: z.coerce.number().int().min(1).max(20).default(2),
    })
      .refine((v) => v.max_occupancy >= v.base_occupancy, { message: 'max_occupancy must be >= base_occupancy' })
      .refine((v) => v.max_adults + v.max_children >= v.max_occupancy, { message: 'max_adults + max_children must be >= max_occupancy' }),
    async commit(client, { hotelId, data, existingInternalId }) {
      if (existingInternalId) {
        await client.query(
          `UPDATE room_types SET name = $2, base_occupancy = $3, max_adults = $4, max_children = $5, max_occupancy = $6
           WHERE id = $1 AND hotel_id = $7`,
          [existingInternalId, data.name, data.base_occupancy, data.max_adults, data.max_children, data.max_occupancy, hotelId]
        );
        return existingInternalId;
      }
      const { rows } = await client.query(
        `INSERT INTO room_types (hotel_id, code, name, base_occupancy, max_adults, max_children, max_occupancy)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         RETURNING id`,
        [hotelId, data.code, data.name, data.base_occupancy, data.max_adults, data.max_children, data.max_occupancy]
      );
      return rows[0].id;
    },
    rollbackSql: `DELETE FROM room_types WHERE id = ANY($1::uuid[])`,
  },

  rooms: {
    columns: ['external_id', 'room_type_code', 'room_number'],
    example: { external_id: 'RM-101', room_type_code: 'DLX', room_number: '101' },
    schema: z.object({
      external_id: z.string().trim().min(1).max(120).optional(),
      room_type_code: z.string().trim().min(1).max(30).transform((s) => s.toUpperCase()),
      room_number: z.string().trim().min(1).max(20),
    }),
    async commit(client, { hotelId, data, existingInternalId }) {
      const { rows: rtRows } = await client.query(
        `SELECT id FROM room_types WHERE hotel_id = $1 AND upper(code) = upper($2) AND deleted_at IS NULL`,
        [hotelId, data.room_type_code]
      );
      if (!rtRows[0]) throw new Error(`Room type code '${data.room_type_code}' not found`);
      if (existingInternalId) {
        await client.query(`UPDATE rooms SET room_type_id = $2, room_number = $3 WHERE id = $1`, [existingInternalId, rtRows[0].id, data.room_number]);
        return existingInternalId;
      }
      const { rows } = await client.query(
        `INSERT INTO rooms (hotel_id, room_type_id, room_number, status) VALUES ($1,$2,$3,'active') RETURNING id`,
        [hotelId, rtRows[0].id, data.room_number]
      );
      return rows[0].id;
    },
    rollbackSql: `DELETE FROM rooms WHERE id = ANY($1::uuid[])`,
  },

  guests: {
    columns: ['external_id', 'first_name', 'last_name', 'email', 'phone'],
    example: { external_id: 'G-1', first_name: 'Aarav', last_name: 'Patel', email: 'aarav@example.com', phone: '+919876543210' },
    schema: z.object({
      external_id: z.string().trim().min(1).max(120).optional(),
      first_name: z.string().trim().min(1).max(100),
      last_name: z.string().trim().max(100).optional(),
      email: z.string().trim().email().max(255).optional(),
      phone: z.string().trim().max(40).optional(),
    }),
    async commit(client, { hotelId, data, existingInternalId, actor }) {
      const email = normalizeEmail(data.email);
      const phoneE164 = normalizePhoneE164(data.phone, 'IN');
      if (existingInternalId) {
        await client.query(
          `UPDATE guests SET first_name = $2, last_name = $3, email = $4, phone = $5, phone_e164 = $6 WHERE id = $1`,
          [existingInternalId, data.first_name, data.last_name ?? null, email, data.phone ?? null, phoneE164]
        );
        return existingInternalId;
      }
      const { rows } = await client.query(
        `INSERT INTO guests (first_name, last_name, email, phone, phone_e164, created_by)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [data.first_name, data.last_name ?? null, email, data.phone ?? null, phoneE164, actor.id]
      );
      if (hotelId) {
        await client.query(
          `INSERT INTO guest_hotel_links (guest_id, hotel_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
          [rows[0].id, hotelId]
        );
      }
      return rows[0].id;
    },
    rollbackSql: `DELETE FROM guests WHERE id = ANY($1::uuid[])`,
  },

  stock_items: {
    columns: ['external_id', 'sku', 'name', 'category', 'base_uom'],
    example: { external_id: 'SI-1', sku: 'RICE-1', name: 'Basmati Rice', category: 'grain', base_uom: 'g' },
    schema: z.object({
      external_id: z.string().trim().min(1).max(120).optional(),
      sku: z.string().trim().min(1).max(60).transform((s) => s.toUpperCase()),
      name: z.string().trim().min(1).max(200),
      category: z.string().trim().max(100).optional(),
      base_uom: z.string().trim().min(1).max(20).transform((s) => s.toLowerCase()),
    }),
    async commit(client, { data, existingInternalId }) {
      if (existingInternalId) {
        await client.query(`UPDATE stock_items SET name = $2, category = $3, base_uom = $4 WHERE id = $1`, [existingInternalId, data.name, data.category ?? null, data.base_uom]);
        return existingInternalId;
      }
      const { rows } = await client.query(
        `INSERT INTO stock_items (sku, name, category, base_uom) VALUES ($1,$2,$3,$4) RETURNING id`,
        [data.sku, data.name, data.category ?? null, data.base_uom]
      );
      return rows[0].id;
    },
    rollbackSql: `DELETE FROM stock_items WHERE id = ANY($1::uuid[])`,
  },

  reservations: {
    columns: ['external_id', 'contact_name', 'contact_email', 'room_type_code', 'rate_plan_code', 'check_in', 'check_out', 'adults', 'total_amount'],
    example: { external_id: 'RES-OLD-1', contact_name: 'Past Guest', contact_email: 'past@example.com', room_type_code: 'DLX', rate_plan_code: 'BAR', check_in: '2025-01-10', check_out: '2025-01-12', adults: 2, total_amount: 8000 },
    schema: z.object({
      external_id: z.string().trim().min(1).max(120).optional(),
      contact_name: z.string().trim().min(1).max(150),
      contact_email: z.string().trim().email().max(255),
      room_type_code: z.string().trim().min(1).max(30),
      rate_plan_code: z.string().trim().min(1).max(30),
      check_in: dateStr,
      check_out: dateStr,
      adults: z.coerce.number().int().min(1).max(20).default(2),
      total_amount: z.coerce.number().min(0).max(99999999).default(0),
    }).refine((v) => v.check_out > v.check_in, { message: 'check_out must be after check_in' }),
    async commit(client, { hotelId, data, existingInternalId, actor, externalSystem }) {
      if (existingInternalId) return existingInternalId;
      const { rows: hRows } = await client.query(`SELECT timezone, currency_code FROM hotels WHERE id = $1`, [hotelId]);
      const today = getHotelLocalDate(hRows[0]?.timezone || 'Asia/Kolkata');

      // Past stays are imported as historical records and NEVER take live inventory.
      if (data.check_out <= today) {
        const confNo = `HIST-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
        const { rows } = await client.query(
          `INSERT INTO reservations (
             hotel_id, confirmation_no, status, source, contact_name, contact_email,
             currency_code, subtotal, total_amount, is_historical, created_by
           )
           VALUES ($1,$2,'checked_out','direct',$3,$4,$5,$6,$6,TRUE,$7)
           RETURNING id`,
          [hotelId, confNo, data.contact_name, data.contact_email, hRows[0]?.currency_code || 'INR', data.total_amount, actor.id]
        );
        return rows[0].id;
      }

      // Future stays delegate through the booking service so inventory is properly taken!
      const { rows: rtRows } = await client.query(
        `SELECT id FROM room_types WHERE hotel_id = $1 AND upper(code) = upper($2) AND deleted_at IS NULL`,
        [hotelId, data.room_type_code]
      );
      const { rows: rpRows } = await client.query(
        `SELECT id FROM rate_plans WHERE hotel_id = $1 AND upper(code) = upper($2) AND deleted_at IS NULL`,
        [hotelId, data.rate_plan_code]
      );
      if (!rtRows[0] || !rpRows[0]) {
        throw new Error(`Room type '${data.room_type_code}' or rate plan '${data.rate_plan_code}' not found`);
      }
      const res = await createReservation(
        hotelId,
        {
          source: 'direct',
          status: 'confirmed',
          contact_name: data.contact_name,
          contact_email: data.contact_email,
          rooms: [{ room_type_id: rtRows[0].id, rate_plan_id: rpRows[0].id, check_in: data.check_in, check_out: data.check_out, adults: data.adults, children: 0 }],
        },
        actor,
        data.external_id ? `import:${externalSystem}:${data.external_id}` : null
      );
      return res.reservation.id;
    },
    rollbackSql: `DELETE FROM reservations WHERE id = ANY($1::uuid[])`,
  },
};
