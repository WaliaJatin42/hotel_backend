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
  { key: 'work_order', name: 'Work Orders', actions: ['read', 'create', 'edit', 'assign', 'complete', 'verify', 'delete'] },
  { key: 'asset', name: 'Assets', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'pm_schedule', name: 'PM Schedules', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'vendor', name: 'Vendors', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'outlet', name: 'Outlets', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'menu', name: 'Menu', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'pos_order', name: 'POS Orders', actions: ['read', 'create', 'edit', 'void', 'discount', 'settle', 'charge_to_room'] },
  { key: 'dining_table', name: 'Dining Tables', actions: ['read', 'edit'] },
  { key: 'table_reservation', name: 'Table Reservations', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'kitchen', name: 'Kitchen', actions: ['read', 'update'] },
  { key: 'banquet', name: 'Banquets', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'stock_item', name: 'Stock Items', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'store', name: 'Stores', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'stock', name: 'Stock', actions: ['read', 'issue', 'adjust', 'transfer', 'count'] },
  { key: 'purchase_requisition', name: 'Purchase Requisitions', actions: ['read', 'create', 'edit', 'approve'] },
  { key: 'purchase_order', name: 'Purchase Orders', actions: ['read', 'create', 'edit', 'approve', 'send', 'cancel'] },
  { key: 'goods_receipt', name: 'Goods Receipts', actions: ['read', 'create'] },
  { key: 'recipe', name: 'Recipes', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'notification_template', name: 'Notification Templates', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'notification_rule', name: 'Notification Rules', actions: ['read', 'edit'] },
  { key: 'notification', name: 'Notifications', actions: ['read', 'resend'] },
  { key: 'notification_provider', name: 'Notification Providers', actions: ['read', 'edit'] },
  { key: 'report', name: 'Reports', actions: ['read', 'read_financial', 'export', 'schedule'] },
  { key: 'dashboard', name: 'Dashboard', actions: ['read'] },
  { key: 'channel', name: 'Channels', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'channel_mapping', name: 'Channel Mappings', actions: ['read', 'edit'] },
  { key: 'channel_sync', name: 'Channel Sync', actions: ['read', 'run'] },
  { key: 'api_key', name: 'API Keys', actions: ['read', 'create', 'revoke'] },
  { key: 'booking_engine', name: 'Booking Engine', actions: ['read', 'edit'] },
  { key: 'integration', name: 'Integrations', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'accounting_export', name: 'Accounting Exports', actions: ['read', 'create'] },
  { key: 'statutory_report', name: 'Statutory Reports', actions: ['read', 'submit'] },
  { key: 'door_lock', name: 'Door Locks', actions: ['read', 'edit', 'issue'] },
  { key: 'webhook', name: 'Webhooks', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'employee', name: 'Employees', actions: ['read', 'create', 'edit', 'terminate'] },
  { key: 'department', name: 'Departments', actions: ['read', 'create', 'edit', 'delete'] },
  { key: 'roster', name: 'Roster', actions: ['read', 'edit'] },
  { key: 'attendance', name: 'Attendance', actions: ['read', 'clock_self', 'edit', 'approve'] },
  { key: 'leave', name: 'Leave', actions: ['read', 'request_own', 'approve', 'manage_types'] },
  { key: 'payroll', name: 'Payroll', actions: ['read', 'run', 'approve'] },
  { key: 'employee_document', name: 'Employee Documents', actions: ['read', 'create', 'delete'] },
  { key: 'auth_security', name: 'Auth Security', actions: ['read', 'force_logout', 'reset_mfa', 'reset_password', 'manage_policy'] },
  { key: 'approval', name: 'Approvals', actions: ['read', 'decide', 'read_all', 'manage_policy', 'bypass'] },
  { key: 'setting', name: 'Settings', actions: ['read', 'edit', 'edit_sensitive'] },
  { key: 'feature_flag', name: 'Feature Flags', actions: ['read', 'edit'] },
  { key: 'numbering', name: 'Numbering Formats', actions: ['read', 'edit'] },
  { key: 'import', name: 'Data Import', actions: ['read', 'create', 'run', 'rollback'] },
];

const DEFAULT_LEAVE_TYPES = [
  { code: 'ANNUAL', name: 'Annual Leave', is_paid: true, annual_quota: 18, carry_forward_max: 6, requires_document: false },
  { code: 'SICK', name: 'Sick Leave', is_paid: true, annual_quota: 10, carry_forward_max: 0, requires_document: true },
  { code: 'CASUAL', name: 'Casual Leave', is_paid: true, annual_quota: 7, carry_forward_max: 0, requires_document: false },
  { code: 'UNPAID', name: 'Unpaid Leave', is_paid: false, annual_quota: 0, carry_forward_max: 0, requires_document: false },
];

const DEFAULT_CHANNELS = [
  { code: 'booking_com', name: 'Booking.com', channel_type: 'ota', adapter_key: 'fake' },
  { code: 'expedia', name: 'Expedia', channel_type: 'ota', adapter_key: 'fake' },
  { code: 'siteminder', name: 'SiteMinder', channel_type: 'channel_manager', adapter_key: 'fake' },
  { code: 'website', name: 'Website Booking Engine', channel_type: 'website', adapter_key: 'website' },
];

const DEFAULT_NOTIFICATION_TEMPLATES = [
  {
    event_key: 'reservation.confirmed',
    channel: 'email',
    language: 'en',
    subject: 'Booking Confirmed: {{confirmation_no}} at {{hotel_name}}',
    body: 'Hello {{guest_name}}, your reservation {{confirmation_no}} at {{hotel_name}} from {{check_in}} to {{check_out}} is confirmed.',
    variables: ['guest_name', 'confirmation_no', 'hotel_name', 'check_in', 'check_out'],
  },
  {
    event_key: 'reservation.modified',
    channel: 'email',
    language: 'en',
    subject: 'Booking Updated: {{confirmation_no}} at {{hotel_name}}',
    body: 'Hello {{guest_name}}, your reservation {{confirmation_no}} at {{hotel_name}} has been updated ({{check_in}} to {{check_out}}).',
    variables: ['guest_name', 'confirmation_no', 'hotel_name', 'check_in', 'check_out'],
  },
  {
    event_key: 'reservation.cancelled',
    channel: 'email',
    language: 'en',
    subject: 'Booking Cancelled: {{confirmation_no}}',
    body: 'Hello {{guest_name}}, your reservation {{confirmation_no}} at {{hotel_name}} has been cancelled.',
    variables: ['guest_name', 'confirmation_no', 'hotel_name'],
  },
  {
    event_key: 'reservation.arrival_reminder',
    channel: 'email',
    language: 'en',
    subject: 'We look forward to welcoming you tomorrow at {{hotel_name}}',
    body: 'Hello {{guest_name}}, reminder for your stay ({{confirmation_no}}) arriving {{check_in}} at {{hotel_name}}.',
    variables: ['guest_name', 'confirmation_no', 'hotel_name', 'check_in'],
  },
  {
    event_key: 'stay.checked_in',
    channel: 'email',
    language: 'en',
    subject: 'Welcome to {{hotel_name}}',
    body: 'Welcome {{guest_name}}! You are checked in to room {{room_number}} at {{hotel_name}}. Enjoy your stay.',
    variables: ['guest_name', 'hotel_name', 'room_number'],
  },
  {
    event_key: 'invoice.issued',
    channel: 'email',
    language: 'en',
    subject: 'Invoice {{invoice_no}} from {{hotel_name}}',
    body: 'Hello {{guest_name}}, invoice {{invoice_no}} for {{total}} {{currency}} has been issued by {{hotel_name}}.',
    variables: ['guest_name', 'invoice_no', 'total', 'currency', 'hotel_name'],
  },
  {
    event_key: 'stay.survey_request',
    channel: 'email',
    language: 'en',
    subject: 'How was your stay at {{hotel_name}}?',
    body: 'Thank you for staying with us, {{guest_name}}! Please share your feedback about {{hotel_name}}. {{unsubscribe_url}}',
    variables: ['guest_name', 'hotel_name', 'unsubscribe_url'],
  },
  {
    event_key: 'stock.low',
    channel: 'in_app',
    language: 'en',
    subject: 'Low Stock: {{item_name}}',
    body: '{{item_name}} in {{store_name}} is at {{quantity}} (reorder level: {{reorder_level}}).',
    variables: ['item_name', 'store_name', 'quantity', 'reorder_level'],
  },
  {
    event_key: 'maintenance.critical',
    channel: 'in_app',
    language: 'en',
    subject: 'Critical Work Order: {{wo_no}}',
    body: 'Critical issue reported: {{title}}.',
    variables: ['wo_no', 'title'],
  },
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

    for (const tpl of DEFAULT_NOTIFICATION_TEMPLATES) {
      await client.query(
        `INSERT INTO notification_templates (
           hotel_id, event_key, channel, language, subject, body, variables, version, is_active
         )
         VALUES (NULL, $1, $2, $3, $4, $5, $6::jsonb, 1, TRUE)
         ON CONFLICT ((COALESCE(hotel_id, '00000000-0000-0000-0000-000000000000'::uuid)), event_key, channel, language)
         DO NOTHING`,
        [tpl.event_key, tpl.channel, tpl.language, tpl.subject, tpl.body, JSON.stringify(tpl.variables)]
      );
    }

    for (const ch of DEFAULT_CHANNELS) {
      await client.query(
        `INSERT INTO channels (code, name, channel_type, adapter_key, is_active)
         VALUES ($1, $2, $3, $4, TRUE)
         ON CONFLICT (code) DO NOTHING`,
        [ch.code, ch.name, ch.channel_type, ch.adapter_key]
      );
    }

    for (const lt of DEFAULT_LEAVE_TYPES) {
      await client.query(
        `INSERT INTO leave_types (code, name, is_paid, annual_quota, carry_forward_max, requires_document)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (code) DO NOTHING`,
        [lt.code, lt.name, lt.is_paid, lt.annual_quota, lt.carry_forward_max, lt.requires_document]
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
