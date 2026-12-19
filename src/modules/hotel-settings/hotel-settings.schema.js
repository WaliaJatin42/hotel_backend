import { z } from 'zod';

export const hotelIdParamSchema = z.strictObject({
  hotelId: z.uuid(),
});

export const hotelSettingsSchema = z
  .strictObject({
    cancellation_policy: z.string().trim().max(2000).optional(),
    child_policy: z.string().trim().max(2000).optional(),
    pet_policy: z.string().trim().max(2000).optional(),
    smoking_policy: z.string().trim().max(2000).optional(),
    date_format: z.enum(['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD']).optional(),
    time_format: z.enum(['12h', '24h']).optional(),
    invoice_prefix: z.string().trim().max(20).optional(),
    receipt_footer: z.string().trim().max(500).optional(),
    default_tax_inclusive: z.boolean().optional(),
    allow_early_check_in: z.boolean().optional(),
    allow_late_check_out: z.boolean().optional(),
    require_id_for_adults: z.boolean().optional(),
    block_dirty_room_check_in: z.boolean().optional(),
    require_zero_balance_check_out: z.boolean().optional(),
    block_blacklisted_guests: z.boolean().optional(),
    hk_skip_inspection: z.boolean().optional(),
    hk_stayover_every_n_days: z.number().int().min(1).max(14).optional(),
    hk_enable_turndown: z.boolean().optional(),
    maintenance_separate_verifier: z.boolean().optional(),
    po_approval_threshold: z.number().min(0).max(9999999999).optional(),
    po_receive_tolerance_pct: z.number().min(0).max(100).optional(),
    min_booking_nights: z.number().int().min(1).max(365).optional(),
    max_booking_nights: z.number().int().min(1).max(365).optional(),
  })
  .refine(
    (data) =>
      data.min_booking_nights === undefined ||
      data.max_booking_nights === undefined ||
      data.max_booking_nights >= data.min_booking_nights,
    { message: 'max_booking_nights must be greater than or equal to min_booking_nights' }
  );
