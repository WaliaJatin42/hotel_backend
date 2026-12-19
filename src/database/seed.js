import 'dotenv/config';
import argon2 from 'argon2';
import { pool, tx } from './db.js';
import { getHotelLocalDate } from '../common/dates.js';

const STARTER_CHARGE_CODES = [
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

const PERMISSION_GROUPS = [
  { key: 'user', name: 'Users', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'role', name: 'Roles', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'hotel', name: 'Hotels', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'structure', name: 'Buildings & Floors', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'room_type', name: 'Room Types', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'room', name: 'Rooms', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'amenity', name: 'Amenities', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'tax_rule', name: 'Tax Rules', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'hotel_settings', name: 'Hotel Settings', actions: ['read', 'edit'] },
  { key: 'inventory', name: 'Inventory', actions: ['read', 'edit'] },
  { key: 'rate_plan', name: 'Rate Plans', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'rate', name: 'Rates', actions: ['read', 'edit'] },
  { key: 'promotion', name: 'Promotions', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'package', name: 'Packages', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'cancellation_policy', name: 'Cancellation Policies', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'reservation', name: 'Reservations', actions: ['read', 'create', 'edit', 'cancel', 'override_rate'] },
  { key: 'group_booking', name: 'Group Bookings', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'waitlist', name: 'Waitlist', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'guest', name: 'Guests', actions: ['read', 'create', 'edit', 'delete', 'merge'] },
  { key: 'guest_document', name: 'Guest Documents', actions: ['read', 'create', 'delete'] },
  { key: 'loyalty', name: 'Loyalty', actions: ['read', 'adjust', 'redeem'] },
  { key: 'guest_feedback', name: 'Guest Feedback', actions: ['read', 'create', 'edit'] },
  { key: 'company', name: 'Companies', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'front_desk', name: 'Front Desk', actions: ['read', 'handover'] },
  { key: 'stay', name: 'Stays', actions: ['read', 'check_in', 'check_out', 'edit'] },
  { key: 'key_card', name: 'Key Cards', actions: ['read', 'issue', 'revoke'] },
  { key: 'guest_request', name: 'Guest Requests', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'folio', name: 'Folios', actions: ['read', 'charge', 'adjust', 'transfer', 'void'] },
  { key: 'payment', name: 'Payments', actions: ['read', 'create', 'refund'] },
  { key: 'invoice', name: 'Invoices', actions: ['read', 'create', 'credit_note'] },
  { key: 'charge_code', name: 'Charge Codes', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'night_audit', name: 'Night Audit', actions: ['read', 'run'] },
  { key: 'housekeeping', name: 'Housekeeping', actions: ['read'] },
  { key: 'hk_task', name: 'Housekeeping Tasks', actions: ['read', 'create', 'edit', 'assign', 'inspect', 'update_own'] },
  { key: 'room_block', name: 'Room Blocks', actions: ['read', 'create', 'delete'] },
  { key: 'linen', name: 'Linen', actions: ['read', 'edit'] },
  { key: 'lost_found', name: 'Lost & Found', actions: ['read', 'create', 'edit'] },
];

async function seed() {
  const email = process.env.SUPERADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.SUPERADMIN_PASSWORD;

  if (!email || !password) {
    throw new Error('SUPERADMIN_EMAIL and SUPERADMIN_PASSWORD must be set');
  }

  await tx(async (client) => {
    for (const group of PERMISSION_GROUPS) {
      // Update name on conflict so RETURNING id works without a second SELECT.
      const { rows } = await client.query(
        `INSERT INTO permission_groups (key, name)
         VALUES ($1, $2)
         ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name
         RETURNING id`,
        [group.key, group.name]
      );
      const groupId = rows[0].id;

      for (const action of group.actions) {
        const key = `${group.key}.${action}`;
        await client.query(
          `INSERT INTO permissions (group_id, key, action)
           VALUES ($1, $2, $3)
           ON CONFLICT (key) DO NOTHING`,
          [groupId, key, action]
        );
      }
    }

    const existing = await client.query(
      `SELECT id FROM users
       WHERE LOWER(email) = LOWER($1) AND deleted_at IS NULL`,
      [email]
    );

    if (existing.rowCount === 0) {
      const passwordHash = await argon2.hash(password);
      await client.query(
        `INSERT INTO users (email, password_hash, name, is_super_admin, is_active)
         VALUES ($1, $2, $3, TRUE, TRUE)`,
        [email, passwordHash, 'Super Admin']
      );
    }

    const { rows: hotels } = await client.query(
      `SELECT id, timezone FROM hotels WHERE deleted_at IS NULL`
    );
    for (const h of hotels) {
      const today = getHotelLocalDate(h.timezone || 'Asia/Kolkata');
      await client.query(
        `INSERT INTO hotel_business_dates (hotel_id, business_date)
         VALUES ($1, $2::date)
         ON CONFLICT (hotel_id) DO NOTHING`,
        [h.id, today]
      );
      for (const cc of STARTER_CHARGE_CODES) {
        await client.query(
          `INSERT INTO charge_codes (hotel_id, code, name, category, tax_applies_to, department)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (hotel_id, code) DO NOTHING`,
          [h.id, cc.code, cc.name, cc.category, cc.tax_applies_to, cc.department]
        );
      }
    }
  });

  console.log('Seed completed successfully.');
}

seed()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
