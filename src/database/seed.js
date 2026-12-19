import 'dotenv/config';
import argon2 from 'argon2';
import { pool, tx } from './db.js';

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
