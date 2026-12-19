import { z } from 'zod';

export const SETTINGS_REGISTRY = {
  // Security
  'security.mfa_required_for_super_admin': {
    schema: z.boolean(),
    default: true,
    scope: 'group',
    sensitive: true,
    description: 'Require MFA for all super-admin accounts',
  },
  'security.password_min_length': {
    schema: z.number().int().min(8).max(64),
    default: 8,
    scope: 'group',
    sensitive: false,
    description: 'Minimum password length',
  },
  'security.session_idle_minutes': {
    schema: z.number().int().min(5).max(1440),
    default: 60,
    scope: 'group',
    sensitive: false,
    description: 'Idle timeout before re-authentication',
  },

  // Front Desk & Booking
  'front_desk.block_dirty_room_check_in': {
    schema: z.boolean(),
    default: true,
    scope: 'both',
    sensitive: false,
    description: 'Block check-in to dirty rooms',
  },
  'front_desk.require_zero_balance_check_out': {
    schema: z.boolean(),
    default: true,
    scope: 'both',
    sensitive: false,
    description: 'Require zero folio balance at check-out',
  },
  'front_desk.require_id_for_adults': {
    schema: z.boolean(),
    default: true,
    scope: 'both',
    sensitive: false,
    description: 'Require ID document for adult guests at check-in',
  },
  'front_desk.block_blacklisted_guests': {
    schema: z.boolean(),
    default: true,
    scope: 'both',
    sensitive: false,
    description: 'Block check-in for blacklisted guests',
  },
  'booking.min_nights': {
    schema: z.number().int().min(1).max(365),
    default: 1,
    scope: 'both',
    sensitive: false,
    description: 'Minimum stay nights',
  },
  'booking.max_nights': {
    schema: z.number().int().min(1).max(365),
    default: 90,
    scope: 'both',
    sensitive: false,
    description: 'Maximum stay nights',
  },

  // Housekeeping & Maintenance
  'hk.skip_inspection': {
    schema: z.boolean(),
    default: false,
    scope: 'both',
    sensitive: false,
    description: 'Allow clean rooms without inspection step',
  },
  'hk.stayover_every_n_days': {
    schema: z.number().int().min(1).max(14),
    default: 1,
    scope: 'both',
    sensitive: false,
    description: 'Frequency of stayover cleaning tasks',
  },
  'maintenance.separate_verifier': {
    schema: z.boolean(),
    default: true,
    scope: 'both',
    sensitive: false,
    description: 'Require verifier to differ from assigned technician',
  },

  // Procurement & Approvals
  'procurement.po_approval_threshold': {
    schema: z.number().min(0).max(9999999999),
    default: 0,
    scope: 'both',
    sensitive: false,
    description: 'PO amount above which approval is required',
  },
  'procurement.po_receive_tolerance_pct': {
    schema: z.number().min(0).max(100),
    default: 0,
    scope: 'both',
    sensitive: false,
    description: 'Allowed over-receive percentage on POs',
  },
  'approval.default_expiry_hours': {
    schema: z.number().int().min(1).max(720),
    default: 72,
    scope: 'both',
    sensitive: false,
    description: 'Default expiry hours for approval requests',
  },

  // Notifications & Branding
  'notifications.quiet_hours_start': {
    schema: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    default: '21:00',
    scope: 'both',
    sensitive: false,
    description: 'Quiet hours start (HH:MM)',
  },
  'notifications.quiet_hours_end': {
    schema: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    default: '08:00',
    scope: 'both',
    sensitive: false,
    description: 'Quiet hours end (HH:MM)',
  },
  'branding.date_format': {
    schema: z.enum(['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD']),
    default: 'DD/MM/YYYY',
    scope: 'both',
    sensitive: false,
    description: 'Display date format',
  },
  'branding.receipt_footer': {
    schema: z.string().max(500),
    default: 'Thank you for staying with us.',
    scope: 'both',
    sensitive: false,
    description: 'Footer text printed on receipts',
  },

  // Feature flags
  'feature.pos_enabled': {
    schema: z.boolean(),
    default: true,
    scope: 'both',
    sensitive: false,
    description: 'Enable F&B and POS module',
  },
  'feature.banquets_enabled': {
    schema: z.boolean(),
    default: true,
    scope: 'both',
    sensitive: false,
    description: 'Enable banquet hall bookings',
  },
  'feature.payroll_enabled': {
    schema: z.boolean(),
    default: false,
    scope: 'both',
    sensitive: false,
    description: 'Enable payroll processing',
  },
};

export function listRegistryMetadata() {
  return Object.entries(SETTINGS_REGISTRY).map(([key, def]) => ({
    key,
    default: def.default,
    scope: def.scope,
    sensitive: def.sensitive,
    description: def.description,
  }));
}
