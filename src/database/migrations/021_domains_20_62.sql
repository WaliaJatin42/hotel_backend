-- =============================================================================
-- Migration 021: Domains 20 to 62 (Complete Design Catalogue)
-- Database: PostgreSQL (hotel_db)
-- Prerequisites: Domains 0-19 schema, extensions: pgcrypto, btree_gist, pg_trgm
-- Safe/idempotent where supported via IF NOT EXISTS.
-- Note: Domain 53 multi-tenant FORCE ROW LEVEL SECURITY on hotels is included
--       below as a commented block so existing single-group Databases &
--       Domains 0-19 continue working until SaaS multi-tenancy is enabled.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE EXTENSION IF NOT EXISTS pg_trgm;


-- === [Domain 20: Finance and Accounting] (line 37) ===
CREATE TABLE IF NOT EXISTS gl_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  account_type TEXT NOT NULL CHECK (account_type IN ('asset','liability','equity','revenue','expense')),
  parent_id UUID REFERENCES gl_accounts(id),
  is_postable BOOLEAN NOT NULL DEFAULT true, is_active BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS fiscal_periods (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_entity_id UUID, period_start DATE NOT NULL, period_end DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  UNIQUE (legal_entity_id, period_start)
);
CREATE TABLE IF NOT EXISTS journal_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  hotel_id UUID REFERENCES hotels(id), entry_no TEXT NOT NULL UNIQUE,
  entry_date DATE NOT NULL, description TEXT,
  source TEXT NOT NULL DEFAULT 'manual',   -- night_audit, ap, ar, depreciation, manual
  source_ref TEXT, reverses_id UUID REFERENCES journal_entries(id),
  total_debit NUMERIC(14,2) NOT NULL, total_credit NUMERIC(14,2) NOT NULL,
  posted_by UUID REFERENCES users(id), posted_at TIMESTAMPTZ DEFAULT now(),
  CHECK (total_debit = total_credit)
);
CREATE UNIQUE INDEX IF NOT EXISTS journal_source_uq ON journal_entries (source, source_ref) WHERE source <> 'manual';
CREATE TABLE IF NOT EXISTS journal_lines (
  id BIGSERIAL PRIMARY KEY,
  entry_id UUID NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES gl_accounts(id),
  hotel_id UUID REFERENCES hotels(id), department TEXT,
  debit NUMERIC(14,2) NOT NULL DEFAULT 0, credit NUMERIC(14,2) NOT NULL DEFAULT 0,
  CHECK ((debit = 0) <> (credit = 0))
);
CREATE INDEX IF NOT EXISTS journal_lines_acct_idx ON journal_lines (account_id, entry_id);


-- === [Domain 20: Finance and Accounting] (line 71) ===
CREATE TABLE IF NOT EXISTS ap_bills (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  hotel_id UUID NOT NULL REFERENCES hotels(id), vendor_id UUID NOT NULL REFERENCES vendors(id),
  bill_no TEXT NOT NULL, bill_date DATE NOT NULL, due_date DATE NOT NULL,
  po_id UUID REFERENCES purchase_orders(id), grn_id UUID REFERENCES goods_receipts(id),
  currency_code CHAR(3) NOT NULL, subtotal NUMERIC(14,2) NOT NULL, tax_total NUMERIC(14,2) NOT NULL DEFAULT 0,
  total NUMERIC(14,2) NOT NULL, paid_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  match_status TEXT NOT NULL DEFAULT 'unmatched' CHECK (match_status IN ('unmatched','matched','variance')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','part_paid','paid','void')),
  UNIQUE (vendor_id, bill_no)
);
CREATE TABLE IF NOT EXISTS ap_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  hotel_id UUID NOT NULL REFERENCES hotels(id), vendor_id UUID NOT NULL REFERENCES vendors(id),
  paid_on DATE NOT NULL, method TEXT NOT NULL, amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  bank_account_id UUID, reference TEXT, created_by UUID REFERENCES users(id), approved_by UUID REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS ap_allocations (
  payment_id UUID REFERENCES ap_payments(id) ON DELETE CASCADE,
  bill_id UUID REFERENCES ap_bills(id), amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  PRIMARY KEY (payment_id, bill_id)
);
CREATE TABLE IF NOT EXISTS ar_receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  hotel_id UUID NOT NULL REFERENCES hotels(id), company_id UUID NOT NULL REFERENCES companies(id),
  received_on DATE NOT NULL, method TEXT NOT NULL, amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  reference TEXT, bank_account_id UUID
);
CREATE TABLE IF NOT EXISTS ar_allocations (
  receipt_id UUID REFERENCES ar_receipts(id) ON DELETE CASCADE,
  invoice_id UUID REFERENCES invoices(id), amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  PRIMARY KEY (receipt_id, invoice_id)
);
CREATE TABLE IF NOT EXISTS bank_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  hotel_id UUID REFERENCES hotels(id), name TEXT NOT NULL, bank_name TEXT,
  account_last4 TEXT, currency_code CHAR(3) NOT NULL, gl_account_id UUID REFERENCES gl_accounts(id)
);
CREATE TABLE IF NOT EXISTS bank_statement_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bank_account_id UUID NOT NULL REFERENCES bank_accounts(id),
  txn_date DATE NOT NULL, description TEXT, reference TEXT,
  amount NUMERIC(14,2) NOT NULL,           -- positive in, negative out
  status TEXT NOT NULL DEFAULT 'unmatched' CHECK (status IN ('unmatched','matched','ignored')),
  import_hash TEXT NOT NULL, UNIQUE (bank_account_id, import_hash)
);
CREATE TABLE IF NOT EXISTS bank_matches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  statement_line_id UUID NOT NULL REFERENCES bank_statement_lines(id),
  match_type TEXT NOT NULL CHECK (match_type IN ('payment','ar_receipt','ap_payment','journal','fee')),
  match_id TEXT NOT NULL, amount NUMERIC(14,2) NOT NULL, matched_by UUID REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS budgets (
  hotel_id UUID REFERENCES hotels(id), fiscal_year SMALLINT, account_id UUID REFERENCES gl_accounts(id),
  month SMALLINT CHECK (month BETWEEN 1 AND 12), amount NUMERIC(14,2) NOT NULL,
  PRIMARY KEY (hotel_id, fiscal_year, account_id, month)
);
CREATE TABLE IF NOT EXISTS fixed_assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  hotel_id UUID NOT NULL REFERENCES hotels(id), asset_id UUID REFERENCES assets(id),
  name TEXT NOT NULL, cost NUMERIC(14,2) NOT NULL, in_service_date DATE NOT NULL,
  method TEXT NOT NULL DEFAULT 'straight_line' CHECK (method IN ('straight_line','declining_balance')),
  useful_life_months INT NOT NULL, salvage_value NUMERIC(14,2) NOT NULL DEFAULT 0,
  accumulated_depreciation NUMERIC(14,2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disposed')), disposed_on DATE
);
CREATE TABLE IF NOT EXISTS depreciation_entries (
  asset_id UUID REFERENCES fixed_assets(id), period_end DATE, amount NUMERIC(14,2) NOT NULL,
  journal_entry_id UUID REFERENCES journal_entries(id), PRIMARY KEY (asset_id, period_end)
);


-- === [Domain 21: Legal Entities and Multi-entity Accounting] (line 150) ===
CREATE TABLE IF NOT EXISTS legal_entities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL, tax_registration_no TEXT, country_code CHAR(2) NOT NULL,
  base_currency CHAR(3) NOT NULL, fiscal_year_start_month SMALLINT NOT NULL DEFAULT 4,
  address TEXT, is_active BOOLEAN NOT NULL DEFAULT true
);
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS legal_entity_id UUID REFERENCES legal_entities(id);
CREATE TABLE IF NOT EXISTS intercompany_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  from_entity_id UUID NOT NULL REFERENCES legal_entities(id), to_entity_id UUID NOT NULL REFERENCES legal_entities(id),
  description TEXT NOT NULL, amount NUMERIC(14,2) NOT NULL, currency_code CHAR(3) NOT NULL,
  txn_date DATE NOT NULL, status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','settled')),
  from_journal_id UUID REFERENCES journal_entries(id), to_journal_id UUID REFERENCES journal_entries(id),
  CHECK (from_entity_id <> to_entity_id)
);

-- === [Domain 22: Tax Jurisdictions Engine] (line 172) ===
CREATE TABLE IF NOT EXISTS tax_jurisdictions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL, authority TEXT, country_code CHAR(2), region TEXT, city TEXT
);
ALTER TABLE tax_rules
  ADD COLUMN IF NOT EXISTS jurisdiction_id UUID REFERENCES tax_jurisdictions(id),
  ADD COLUMN IF NOT EXISTS basis TEXT NOT NULL DEFAULT 'percent' CHECK (basis IN ('percent','flat_room_night','flat_person_night')),
  ADD COLUMN IF NOT EXISTS flat_amount NUMERIC(12,2), ADD COLUMN IF NOT EXISTS max_nights INT,
  ADD COLUMN IF NOT EXISTS apply_order SMALLINT NOT NULL DEFAULT 1, ADD COLUMN IF NOT EXISTS is_compound BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS tax_exemptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  hotel_id UUID REFERENCES hotels(id), guest_id UUID REFERENCES guests(id), company_id UUID REFERENCES companies(id),
  exemption_type TEXT NOT NULL, certificate_no TEXT, valid_from DATE, valid_to DATE,
  jurisdiction_id UUID REFERENCES tax_jurisdictions(id), file_key TEXT,
  verified_by UUID REFERENCES users(id), verified_at TIMESTAMPTZ, is_active BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS tax_applications (
  id BIGSERIAL PRIMARY KEY,
  folio_txn_id BIGINT NOT NULL REFERENCES folio_transactions(id),
  rule_id UUID REFERENCES tax_rules(id), jurisdiction_id UUID,
  base_amount NUMERIC(12,2) NOT NULL, rate NUMERIC(8,4), tax_amount NUMERIC(12,2) NOT NULL, exempted BOOLEAN NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS tax_app_txn_idx ON tax_applications (folio_txn_id);


-- === [Domain 23: Owner and Management Reporting] (line 202) ===
CREATE TABLE IF NOT EXISTS owners (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, email TEXT, tax_registration_no TEXT, user_id UUID REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS hotel_owners (
  hotel_id UUID REFERENCES hotels(id), owner_id UUID REFERENCES owners(id),
  share_percent NUMERIC(6,3) NOT NULL CHECK (share_percent > 0 AND share_percent <= 100), PRIMARY KEY (hotel_id, owner_id)
);
CREATE TABLE IF NOT EXISTS management_contracts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id),
  valid_from DATE NOT NULL, valid_to DATE, fee_rules JSONB NOT NULL, reserve_percent NUMERIC(6,3) NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS owner_statements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), period TEXT NOT NULL,
  revenue NUMERIC(14,2), expenses NUMERIC(14,2), management_fee NUMERIC(14,2), reserve NUMERIC(14,2), net_distributable NUMERIC(14,2),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','published','paid')),
  detail JSONB, approved_by UUID REFERENCES users(id), UNIQUE (hotel_id, period)
);


-- === [Domain 24: Cashiering and Shift Management] (line 226) ===
CREATE TABLE IF NOT EXISTS cashier_shifts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id),
  user_id UUID NOT NULL REFERENCES users(id), station TEXT NOT NULL,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT now(), opening_float NUMERIC(12,2) NOT NULL DEFAULT 0,
  closed_at TIMESTAMPTZ, expected_cash NUMERIC(12,2), counted_cash NUMERIC(12,2), variance NUMERIC(12,2),
  expected_by_method JSONB, counted_by_method JSONB,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','variance_review','approved'))
);
CREATE UNIQUE INDEX IF NOT EXISTS one_open_shift_per_user ON cashier_shifts (user_id) WHERE status = 'open';
CREATE TABLE IF NOT EXISTS cash_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), shift_id UUID NOT NULL REFERENCES cashier_shifts(id),
  movement_type TEXT NOT NULL CHECK (movement_type IN ('safe_drop','pickup','petty_cash','float_add','expense')),
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0), reason TEXT NOT NULL, receipt_file_key TEXT,
  approved_by UUID REFERENCES users(id), created_at TIMESTAMPTZ DEFAULT now()
);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS cashier_shift_id UUID REFERENCES cashier_shifts(id);


-- === [Domain 25: Gift Cards, Vouchers and Deposits] (line 249) ===
CREATE TABLE IF NOT EXISTS stored_value_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID REFERENCES hotels(id),
  kind TEXT NOT NULL CHECK (kind IN ('gift_card','voucher','credit_note','advance_deposit')),
  code_hash TEXT NOT NULL UNIQUE, code_suffix TEXT NOT NULL, currency_code CHAR(3) NOT NULL,
  balance NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (balance >= 0), expires_at DATE,
  guest_id UUID REFERENCES guests(id), reservation_id UUID REFERENCES reservations(id),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','exhausted','expired','void'))
);
CREATE TABLE IF NOT EXISTS stored_value_ledger (
  id BIGSERIAL PRIMARY KEY, account_id UUID NOT NULL REFERENCES stored_value_accounts(id),
  txn_type TEXT NOT NULL CHECK (txn_type IN ('issue','redeem','refund','adjust','expire')),
  amount NUMERIC(12,2) NOT NULL, balance_after NUMERIC(12,2) NOT NULL,
  ref_type TEXT, ref_id TEXT, created_by UUID REFERENCES users(id), created_at TIMESTAMPTZ DEFAULT now()
);


-- === [Domain 26: Revenue Management] (line 276) ===
CREATE TABLE IF NOT EXISTS competitors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id),
  name TEXT NOT NULL, star_rating SMALLINT, weight NUMERIC(4,2) NOT NULL DEFAULT 1, is_active BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS competitor_rates (
  competitor_id UUID REFERENCES competitors(id) ON DELETE CASCADE, stay_date DATE, observed_on DATE,
  room_category TEXT NOT NULL DEFAULT 'standard', rate NUMERIC(12,2), currency_code CHAR(3), sold_out BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (competitor_id, stay_date, observed_on, room_category)
);
CREATE TABLE IF NOT EXISTS market_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID REFERENCES hotels(id),
  name TEXT NOT NULL, from_date DATE NOT NULL, to_date DATE NOT NULL, demand_impact SMALLINT NOT NULL DEFAULT 0   -- -5 to +5
);
CREATE TABLE IF NOT EXISTS pricing_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id),
  name TEXT NOT NULL, priority INT NOT NULL DEFAULT 0, conditions JSONB NOT NULL, action JSONB NOT NULL,
  floor_rate NUMERIC(12,2), ceiling_rate NUMERIC(12,2), max_change_percent NUMERIC(5,2), is_active BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS rate_recommendations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id),
  room_type_id UUID NOT NULL REFERENCES room_types(id), rate_plan_id UUID NOT NULL REFERENCES rate_plans(id),
  stay_date DATE NOT NULL, current_rate NUMERIC(12,2), suggested_rate NUMERIC(12,2) NOT NULL, reason JSONB,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','applied','expired')),
  decided_by UUID REFERENCES users(id), applied_at TIMESTAMPTZ,
  UNIQUE (room_type_id, rate_plan_id, stay_date, status) DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS demand_forecasts (
  hotel_id UUID REFERENCES hotels(id), stay_date DATE, forecast_occupancy NUMERIC(5,2), model_version TEXT, generated_on DATE,
  PRIMARY KEY (hotel_id, stay_date, generated_on)
);

-- === [Domain 27: Sales, Groups and Corporate] (line 311) ===
CREATE TABLE IF NOT EXISTS leads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID REFERENCES hotels(id), company_id UUID REFERENCES companies(id),
  contact_name TEXT NOT NULL, email TEXT, phone TEXT, source TEXT,
  stage TEXT NOT NULL DEFAULT 'new' CHECK (stage IN ('new','contacted','proposal','negotiation','won','lost')),
  expected_value NUMERIC(14,2), expected_date DATE, owner_id UUID REFERENCES users(id), lost_reason TEXT, created_at TIMESTAMPTZ DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sales_activities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), lead_id UUID REFERENCES leads(id) ON DELETE CASCADE, company_id UUID REFERENCES companies(id),
  activity_type TEXT NOT NULL CHECK (activity_type IN ('call','meeting','email','task','site_visit')),
  due_at TIMESTAMPTZ, done_at TIMESTAMPTZ, notes TEXT, user_id UUID REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS agents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, agent_type TEXT NOT NULL DEFAULT 'travel_agent',
  tax_registration_no TEXT, vendor_id UUID REFERENCES vendors(id), default_commission_percent NUMERIC(6,3) NOT NULL DEFAULT 0, is_active BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS contracts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id),
  company_id UUID REFERENCES companies(id), agent_id UUID REFERENCES agents(id),
  valid_from DATE NOT NULL, valid_to DATE NOT NULL, rate_plan_id UUID REFERENCES rate_plans(id),
  discount_percent NUMERIC(6,3), commission_percent NUMERIC(6,3), commission_basis TEXT NOT NULL DEFAULT 'net' CHECK (commission_basis IN ('net','gross')),
  payment_terms_days INT NOT NULL DEFAULT 0, allotment JSONB, terms TEXT, file_key TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','expired','terminated')), approved_by UUID REFERENCES users(id)
);
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS contract_id UUID REFERENCES contracts(id), ADD COLUMN IF NOT EXISTS agent_id UUID REFERENCES agents(id);
CREATE TABLE IF NOT EXISTS commission_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), agent_id UUID NOT NULL REFERENCES agents(id), reservation_id UUID NOT NULL REFERENCES reservations(id),
  basis_amount NUMERIC(12,2) NOT NULL, percent NUMERIC(6,3) NOT NULL, amount NUMERIC(12,2) NOT NULL,
  status TEXT NOT NULL DEFAULT 'accrued' CHECK (status IN ('accrued','approved','paid','void')), ap_bill_id UUID REFERENCES ap_bills(id),
  UNIQUE (reservation_id, agent_id)
);
CREATE TABLE IF NOT EXISTS proposals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), lead_id UUID NOT NULL REFERENCES leads(id), hotel_id UUID NOT NULL REFERENCES hotels(id),
  items JSONB NOT NULL, total NUMERIC(14,2), valid_until DATE, status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','accepted','rejected','expired')),
  group_booking_id UUID REFERENCES group_bookings(id)
);

-- === [Domain 28: Marketing and Campaigns] (line 351) ===
CREATE TABLE IF NOT EXISTS segments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID REFERENCES hotels(id), name TEXT NOT NULL,
  rules JSONB NOT NULL, estimated_size INT, last_evaluated_at TIMESTAMPTZ, created_by UUID REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS campaigns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID REFERENCES hotels(id), name TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('email','sms','whatsapp')), template_id UUID REFERENCES notification_templates(id),
  segment_id UUID REFERENCES segments(id), promo_code TEXT, scheduled_for TIMESTAMPTZ,
  campaign_type TEXT NOT NULL DEFAULT 'one_off' CHECK (campaign_type IN ('one_off','automation')), trigger_event TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','scheduled','sending','sent','paused','cancelled')),
  stats JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE TABLE IF NOT EXISTS campaign_recipients (
  campaign_id UUID REFERENCES campaigns(id) ON DELETE CASCADE, guest_id UUID REFERENCES guests(id),
  notification_id UUID REFERENCES notifications(id), status TEXT NOT NULL DEFAULT 'queued', skip_reason TEXT,
  PRIMARY KEY (campaign_id, guest_id)
);
CREATE TABLE IF NOT EXISTS booking_attribution (
  reservation_id UUID PRIMARY KEY REFERENCES reservations(id), campaign_id UUID REFERENCES campaigns(id), promo_code TEXT, utm JSONB
);

-- === [Domain 29: Upselling] (line 376) ===
CREATE TABLE IF NOT EXISTS upsell_offers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), name TEXT NOT NULL,
  offer_type TEXT NOT NULL CHECK (offer_type IN ('room_upgrade','early_checkin','late_checkout','package','addon')),
  conditions JSONB NOT NULL DEFAULT '{}'::jsonb, price_mode TEXT NOT NULL DEFAULT 'fixed' CHECK (price_mode IN ('fixed','differential')),
  price NUMERIC(12,2), from_room_type_id UUID REFERENCES room_types(id), to_room_type_id UUID REFERENCES room_types(id),
  charge_code_id UUID REFERENCES charge_codes(id), capacity_per_day INT, valid_from DATE, valid_to DATE, is_active BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS upsell_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), offer_id UUID NOT NULL REFERENCES upsell_offers(id),
  reservation_id UUID NOT NULL REFERENCES reservations(id), channel TEXT NOT NULL CHECK (channel IN ('pre_arrival','portal','front_desk','pos')),
  price NUMERIC(12,2) NOT NULL, status TEXT NOT NULL DEFAULT 'offered' CHECK (status IN ('offered','accepted','declined','expired','fulfilled','failed')),
  fulfilled_at TIMESTAMPTZ, UNIQUE (offer_id, reservation_id)
);


-- === [Domain 30: Meetings and Conferences (MICE)] (line 394) ===
CREATE TABLE IF NOT EXISTS hall_layouts (hall_id UUID REFERENCES banquet_halls(id) ON DELETE CASCADE, layout TEXT, capacity INT NOT NULL, PRIMARY KEY (hall_id, layout));
CREATE TABLE IF NOT EXISTS event_equipment (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), name TEXT NOT NULL, quantity INT NOT NULL, daily_rate NUMERIC(12,2)
);
CREATE TABLE IF NOT EXISTS event_equipment_bookings (
  event_id UUID REFERENCES banquet_events(id) ON DELETE CASCADE, equipment_id UUID REFERENCES event_equipment(id), quantity INT NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (event_id, equipment_id)
);
ALTER TABLE banquet_events
  ADD COLUMN IF NOT EXISTS layout TEXT, ADD COLUMN IF NOT EXISTS setup_minutes INT NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS teardown_minutes INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS master_folio_id UUID REFERENCES folios(id), ADD COLUMN IF NOT EXISTS group_booking_id UUID REFERENCES group_bookings(id);
CREATE TABLE IF NOT EXISTS event_agenda_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), event_id UUID NOT NULL REFERENCES banquet_events(id) ON DELETE CASCADE,
  starts_at TIMESTAMPTZ NOT NULL, ends_at TIMESTAMPTZ NOT NULL, title TEXT NOT NULL, service_type TEXT, menu_package JSONB, notes TEXT
);


-- === [Domain 31: Guest Portal and Self Service] (line 415) ===
CREATE TABLE IF NOT EXISTS guest_portal_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), reservation_id UUID NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE, scopes TEXT[] NOT NULL DEFAULT '{view,precheckin,request}', expires_at TIMESTAMPTZ NOT NULL, last_used_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS pre_checkin_submissions (
  reservation_id UUID PRIMARY KEY REFERENCES reservations(id) ON DELETE CASCADE,
  data JSONB NOT NULL, id_document_ids UUID[] NOT NULL DEFAULT '{}', signed_at TIMESTAMPTZ, submitted_at TIMESTAMPTZ DEFAULT now(),
  reviewed_by UUID REFERENCES users(id), reviewed_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), guest_id UUID REFERENCES guests(id),
  reservation_id UUID REFERENCES reservations(id), channel TEXT NOT NULL CHECK (channel IN ('sms','whatsapp','email','web_chat','app')),
  external_ref TEXT, status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','pending','closed')), assigned_to UUID REFERENCES users(id), last_message_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS conversations_inbox_idx ON conversations (hotel_id, status, last_message_at DESC);
CREATE TABLE IF NOT EXISTS conversation_messages (
  id BIGSERIAL PRIMARY KEY, conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK (direction IN ('in','out')), body TEXT, attachments JSONB, provider_ref TEXT, sent_by UUID REFERENCES users(id), created_at TIMESTAMPTZ DEFAULT now()
);
CREATE TABLE IF NOT EXISTS room_qr_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), room_id UUID NOT NULL REFERENCES rooms(id), token_hash TEXT NOT NULL UNIQUE, purpose TEXT NOT NULL DEFAULT 'services', is_active BOOLEAN NOT NULL DEFAULT true
);


-- === [Domain 32: Reputation Management] (line 442) ===
CREATE TABLE IF NOT EXISTS review_sources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), platform TEXT NOT NULL,
  external_id TEXT, credentials_encrypted BYTEA, is_active BOOLEAN NOT NULL DEFAULT true, last_synced_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), source_id UUID NOT NULL REFERENCES review_sources(id),
  external_review_id TEXT NOT NULL, rating NUMERIC(3,1), title TEXT, body TEXT, language CHAR(2), reviewer_name TEXT, reviewed_at TIMESTAMPTZ,
  sentiment TEXT CHECK (sentiment IN ('positive','neutral','negative')), topics TEXT[] NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','assigned','responded','ignored')), assigned_to UUID REFERENCES users(id),
  UNIQUE (source_id, external_review_id)
);
CREATE TABLE IF NOT EXISTS review_responses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), review_id UUID NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
  body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending_approval','posted','failed')), posted_by UUID REFERENCES users(id), posted_at TIMESTAMPTZ
);

-- === [Domain 33: Complaints and Service Recovery] (line 462) ===
CREATE TABLE IF NOT EXISTS cases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), case_no TEXT NOT NULL UNIQUE,
  guest_id UUID REFERENCES guests(id), stay_id UUID REFERENCES stays(id), room_id UUID REFERENCES rooms(id),
  source TEXT NOT NULL, category TEXT NOT NULL, severity TEXT NOT NULL DEFAULT 'medium' CHECK (severity IN ('low','medium','high','critical')),
  description TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','investigating','awaiting_guest','resolved','closed')),
  owner_id UUID REFERENCES users(id), sla_due_at TIMESTAMPTZ, root_cause TEXT, resolution TEXT,
  compensation_type TEXT, compensation_amount NUMERIC(12,2), created_at TIMESTAMPTZ DEFAULT now(), closed_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS case_events (id BIGSERIAL PRIMARY KEY, case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE, event_type TEXT NOT NULL, note TEXT, actor_id UUID REFERENCES users(id), created_at TIMESTAMPTZ DEFAULT now());

-- === [Domain 34: Guest Relocation (Walk) Management] (line 476) ===
CREATE TABLE IF NOT EXISTS partner_hotels (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), name TEXT NOT NULL,
  phone TEXT, email TEXT, agreed_rate NUMERIC(12,2), distance_km NUMERIC(5,1), is_active BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS relocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), reservation_id UUID NOT NULL REFERENCES reservations(id),
  partner_hotel_id UUID REFERENCES partner_hotels(id), reason TEXT NOT NULL, nights INT NOT NULL, partner_cost NUMERIC(12,2), transport_cost NUMERIC(12,2),
  compensation JSONB, status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','approved','confirmed','guest_moved','returned','cancelled')),
  approved_by UUID REFERENCES users(id), returned_at TIMESTAMPTZ
);

-- === [Domain 35: Concierge, Transport and Parking] (line 491) ===
CREATE TABLE IF NOT EXISTS concierge_services (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), name TEXT NOT NULL,
  service_type TEXT NOT NULL CHECK (service_type IN ('airport_transfer','taxi','tour','car_rental','parking','valet','other')),
  price NUMERIC(12,2) NOT NULL, vendor_id UUID REFERENCES vendors(id), vendor_cost NUMERIC(12,2), charge_code_id UUID REFERENCES charge_codes(id), lead_hours INT NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS service_bookings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), service_id UUID NOT NULL REFERENCES concierge_services(id),
  stay_id UUID REFERENCES stays(id), guest_id UUID REFERENCES guests(id), scheduled_at TIMESTAMPTZ NOT NULL, pickup TEXT, dropoff TEXT, passengers SMALLINT NOT NULL DEFAULT 1,
  vehicle_id UUID, driver_id UUID, status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','confirmed','in_progress','completed','cancelled','no_show')),
  price NUMERIC(12,2), cost NUMERIC(12,2), folio_txn_id BIGINT REFERENCES folio_transactions(id)
);
CREATE TABLE IF NOT EXISTS parking_slots (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), slot_no TEXT NOT NULL, slot_type TEXT, UNIQUE (hotel_id, slot_no));
CREATE TABLE IF NOT EXISTS parking_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), slot_id UUID NOT NULL REFERENCES parking_slots(id), stay_id UUID REFERENCES stays(id),
  plate_no TEXT NOT NULL, starts_at TIMESTAMPTZ NOT NULL, ends_at TIMESTAMPTZ NOT NULL,
  EXCLUDE USING gist (slot_id WITH =, tstzrange(starts_at, ends_at) WITH &&)
);

-- === [Domain 36: Laundry] (line 513) ===
CREATE TABLE IF NOT EXISTS laundry_item_types (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), name TEXT NOT NULL,
  wash_price NUMERIC(12,2), press_price NUMERIC(12,2), dry_clean_price NUMERIC(12,2), express_multiplier NUMERIC(4,2) NOT NULL DEFAULT 1.5
);
CREATE TABLE IF NOT EXISTS laundry_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), order_no TEXT NOT NULL UNIQUE,
  order_kind TEXT NOT NULL DEFAULT 'guest' CHECK (order_kind IN ('guest','house')), stay_id UUID REFERENCES stays(id), room_id UUID REFERENCES rooms(id),
  service_level TEXT NOT NULL DEFAULT 'regular' CHECK (service_level IN ('regular','express')),
  status TEXT NOT NULL DEFAULT 'picked_up' CHECK (status IN ('picked_up','in_process','ready','delivered','cancelled')),
  due_at TIMESTAMPTZ, total NUMERIC(12,2) NOT NULL DEFAULT 0, folio_txn_id BIGINT REFERENCES folio_transactions(id)
);
CREATE TABLE IF NOT EXISTS laundry_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), order_id UUID NOT NULL REFERENCES laundry_orders(id) ON DELETE CASCADE,
  item_type_id UUID NOT NULL REFERENCES laundry_item_types(id), tag_no TEXT, service TEXT NOT NULL, quantity INT NOT NULL CHECK (quantity > 0), unit_price NUMERIC(12,2) NOT NULL, notes TEXT
);
CREATE TABLE IF NOT EXISTS laundry_claims (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), order_id UUID NOT NULL REFERENCES laundry_orders(id), claim_type TEXT NOT NULL CHECK (claim_type IN ('damage','loss')),
  description TEXT, photo_keys TEXT[] NOT NULL DEFAULT '{}', amount NUMERIC(12,2), status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','approved','rejected','paid'))
);

-- === [Domain 37: Spa, Fitness and Activities] (line 537) ===
CREATE TABLE IF NOT EXISTS wellness_services (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), name TEXT NOT NULL,
  duration_minutes INT NOT NULL, buffer_minutes INT NOT NULL DEFAULT 0, price NUMERIC(12,2) NOT NULL, required_skill TEXT, capacity INT NOT NULL DEFAULT 1, charge_code_id UUID REFERENCES charge_codes(id)
);
CREATE TABLE IF NOT EXISTS wellness_resources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), resource_type TEXT NOT NULL CHECK (resource_type IN ('therapist','room','equipment','court')),
  name TEXT NOT NULL, skills TEXT[] NOT NULL DEFAULT '{}', employee_id UUID REFERENCES employees(id), is_active BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS appointments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), service_id UUID NOT NULL REFERENCES wellness_services(id),
  guest_id UUID REFERENCES guests(id), stay_id UUID REFERENCES stays(id), starts_at TIMESTAMPTZ NOT NULL, ends_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'booked' CHECK (status IN ('booked','checked_in','completed','cancelled','no_show')), price NUMERIC(12,2), folio_txn_id BIGINT REFERENCES folio_transactions(id)
);
CREATE TABLE IF NOT EXISTS appointment_resources (
  appointment_id UUID REFERENCES appointments(id) ON DELETE CASCADE, resource_id UUID REFERENCES wellness_resources(id),
  during TSTZRANGE NOT NULL, PRIMARY KEY (appointment_id, resource_id),
  EXCLUDE USING gist (resource_id WITH =, during WITH &&)
);
CREATE TABLE IF NOT EXISTS memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), guest_id UUID NOT NULL REFERENCES guests(id), plan_name TEXT NOT NULL,
  valid_from DATE NOT NULL, valid_to DATE NOT NULL, visits_total INT, visits_used INT NOT NULL DEFAULT 0
);


-- === [Domain 38: Retail and Shop POS] (line 564) ===
ALTER TABLE outlets DROP CONSTRAINT IF EXISTS outlets_outlet_type_check;
ALTER TABLE outlets ADD CONSTRAINT outlets_outlet_type_check CHECK (outlet_type IN ('restaurant','bar','cafe','room_service','banquet','retail'));
CREATE TABLE IF NOT EXISTS product_barcodes (barcode TEXT PRIMARY KEY, menu_item_id UUID NOT NULL REFERENCES menu_items(id), stock_item_id UUID REFERENCES stock_items(id));
CREATE TABLE IF NOT EXISTS pos_returns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), original_order_id UUID NOT NULL REFERENCES pos_orders(id), hotel_id UUID NOT NULL REFERENCES hotels(id),
  items JSONB NOT NULL, refund_amount NUMERIC(12,2) NOT NULL, reason TEXT NOT NULL, approved_by UUID REFERENCES users(id), created_at TIMESTAMPTZ DEFAULT now()
);

-- === [Domain 39: Security and Safety] (line 577) ===
CREATE TABLE IF NOT EXISTS incidents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), incident_no TEXT NOT NULL UNIQUE,
  incident_type TEXT NOT NULL CHECK (incident_type IN ('theft','injury','fire','medical','damage','security','disturbance','other')),
  severity TEXT NOT NULL DEFAULT 'medium' CHECK (severity IN ('low','medium','high','critical')), occurred_at TIMESTAMPTZ NOT NULL,
  location TEXT, room_id UUID REFERENCES rooms(id), description TEXT NOT NULL, involved JSONB NOT NULL DEFAULT '[]'::jsonb,
  evidence_keys TEXT[] NOT NULL DEFAULT '{}', police_report_no TEXT, is_confidential BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','investigating','closed')), reported_by UUID REFERENCES users(id), closed_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS incident_actions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), incident_id UUID NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  action TEXT NOT NULL, owner_id UUID REFERENCES users(id), due_date DATE, done_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS visitor_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), visitor_name TEXT NOT NULL,
  id_last4 TEXT, host_stay_id UUID REFERENCES stays(id), host_employee_id UUID REFERENCES employees(id), purpose TEXT, badge_no TEXT,
  checked_in_at TIMESTAMPTZ NOT NULL DEFAULT now(), checked_out_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS permits_licenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), permit_type TEXT NOT NULL, authority TEXT,
  permit_no TEXT, issued_on DATE, expires_on DATE NOT NULL, reminder_days INT[] NOT NULL DEFAULT '{90,30,7}', file_key TEXT, owner_id UUID REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS permits_expiry_idx ON permits_licenses (hotel_id, expires_on);
CREATE TABLE IF NOT EXISTS emergency_drills (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), drill_type TEXT NOT NULL, held_on DATE NOT NULL,
  participants INT, findings TEXT, next_due DATE
);


-- === [Domain 40: Food Safety and Hygiene (HACCP)] (line 608) ===
CREATE TABLE IF NOT EXISTS temperature_points (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), outlet_id UUID REFERENCES outlets(id),
  name TEXT NOT NULL, point_type TEXT NOT NULL, min_c NUMERIC(5,1) NOT NULL, max_c NUMERIC(5,1) NOT NULL,
  check_every_minutes INT NOT NULL DEFAULT 240, is_active BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS temperature_logs (
  id BIGSERIAL PRIMARY KEY, point_id UUID NOT NULL REFERENCES temperature_points(id), reading_c NUMERIC(5,1) NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(), source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','sensor')),
  in_range BOOLEAN NOT NULL, recorded_by UUID REFERENCES users(id), corrective_action TEXT, reviewed_by UUID REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS temp_logs_idx ON temperature_logs (point_id, recorded_at DESC);
CREATE TABLE IF NOT EXISTS menu_item_allergens (menu_item_id UUID REFERENCES menu_items(id) ON DELETE CASCADE, allergen TEXT NOT NULL, PRIMARY KEY (menu_item_id, allergen));
CREATE TABLE IF NOT EXISTS pest_control_visits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), vendor_id UUID REFERENCES vendors(id),
  visited_on DATE NOT NULL, findings TEXT, treatment TEXT, report_file_key TEXT, next_visit DATE
);


-- === [Domain 41: Quality Audits and Checklists] (line 629) ===
CREATE TABLE IF NOT EXISTS checklist_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, category TEXT NOT NULL, version INT NOT NULL DEFAULT 1,
  definition JSONB NOT NULL, pass_score NUMERIC(5,2), is_active BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS audits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), template_id UUID NOT NULL REFERENCES checklist_templates(id),
  template_version INT NOT NULL, area TEXT, room_id UUID REFERENCES rooms(id), auditor_id UUID REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress','submitted','reviewed')), score NUMERIC(5,2), passed BOOLEAN,
  started_at TIMESTAMPTZ DEFAULT now(), submitted_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS audit_responses (
  audit_id UUID REFERENCES audits(id) ON DELETE CASCADE, question_key TEXT, answer JSONB, score NUMERIC(5,2),
  is_critical_fail BOOLEAN NOT NULL DEFAULT false, comment TEXT, photo_keys TEXT[] NOT NULL DEFAULT '{}', PRIMARY KEY (audit_id, question_key)
);
CREATE TABLE IF NOT EXISTS corrective_actions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), audit_id UUID REFERENCES audits(id),
  question_key TEXT, description TEXT NOT NULL, owner_id UUID REFERENCES users(id), due_date DATE,
  linked_type TEXT, linked_id UUID, status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','done','verified'))
);


-- === [Domain 42: Contracts and Vendor Management] (line 653) ===
CREATE TABLE IF NOT EXISTS vendor_contracts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID REFERENCES hotels(id), vendor_id UUID NOT NULL REFERENCES vendors(id),
  contract_type TEXT NOT NULL, title TEXT NOT NULL, start_date DATE NOT NULL, end_date DATE NOT NULL, annual_value NUMERIC(14,2), currency_code CHAR(3),
  auto_renew BOOLEAN NOT NULL DEFAULT false, notice_days INT NOT NULL DEFAULT 60, sla JSONB, file_key TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','expiring','expired','terminated')), approved_by UUID REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS vendor_contracts_end_idx ON vendor_contracts (end_date) WHERE status IN ('active','expiring');
CREATE TABLE IF NOT EXISTS vendor_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), vendor_id UUID NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  doc_type TEXT NOT NULL, file_key TEXT NOT NULL, expires_on DATE
);
CREATE TABLE IF NOT EXISTS vendor_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), vendor_id UUID NOT NULL REFERENCES vendors(id), hotel_id UUID REFERENCES hotels(id),
  period TEXT NOT NULL, scores JSONB NOT NULL, overall NUMERIC(3,1), comment TEXT, reviewed_by UUID REFERENCES users(id)
);

-- === [Domain 43: Renovation and Project Management] (line 673) ===
CREATE TABLE IF NOT EXISTS projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), name TEXT NOT NULL, project_type TEXT NOT NULL DEFAULT 'renovation',
  budget NUMERIC(14,2) NOT NULL, start_date DATE, end_date DATE, manager_id UUID REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'planning' CHECK (status IN ('planning','approved','in_progress','on_hold','completed','cancelled'))
);
CREATE TABLE IF NOT EXISTS project_phases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE, name TEXT NOT NULL,
  starts_on DATE NOT NULL, ends_on DATE NOT NULL, status TEXT NOT NULL DEFAULT 'planned'
);
CREATE TABLE IF NOT EXISTS project_phase_rooms (
  phase_id UUID REFERENCES project_phases(id) ON DELETE CASCADE, room_id UUID REFERENCES rooms(id), room_block_id UUID REFERENCES room_blocks(id), PRIMARY KEY (phase_id, room_id)
);
CREATE TABLE IF NOT EXISTS project_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), phase_id UUID NOT NULL REFERENCES project_phases(id) ON DELETE CASCADE, title TEXT NOT NULL,
  assignee_id UUID REFERENCES users(id), due_date DATE, done_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS project_costs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE, category TEXT NOT NULL,
  vendor_id UUID REFERENCES vendors(id), description TEXT, amount NUMERIC(14,2) NOT NULL, ap_bill_id UUID REFERENCES ap_bills(id), incurred_on DATE NOT NULL
);

-- === [Domain 44: Energy, Utilities and Smart Rooms] (line 698) ===
CREATE TABLE IF NOT EXISTS meters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), name TEXT NOT NULL,
  meter_type TEXT NOT NULL CHECK (meter_type IN ('electricity','water','gas','diesel','solar')), location TEXT, room_id UUID REFERENCES rooms(id),
  unit TEXT NOT NULL, multiplier NUMERIC(10,4) NOT NULL DEFAULT 1, is_active BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS meter_readings (
  id BIGSERIAL PRIMARY KEY, meter_id UUID NOT NULL REFERENCES meters(id), reading NUMERIC(16,3) NOT NULL, read_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  source TEXT NOT NULL DEFAULT 'manual', is_reset BOOLEAN NOT NULL DEFAULT false, recorded_by UUID REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS meter_readings_idx ON meter_readings (meter_id, read_at DESC);
CREATE TABLE IF NOT EXISTS utility_tariffs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), meter_type TEXT NOT NULL,
  valid_from DATE NOT NULL, slabs JSONB NOT NULL, fixed_charge NUMERIC(12,2) NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS iot_devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), room_id UUID REFERENCES rooms(id),
  device_type TEXT NOT NULL, vendor TEXT, external_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', last_seen_at TIMESTAMPTZ, UNIQUE (hotel_id, external_id)
);
CREATE TABLE IF NOT EXISTS device_events (
  id BIGSERIAL, device_id UUID NOT NULL, occurred_at TIMESTAMPTZ NOT NULL, event_type TEXT NOT NULL, value JSONB, PRIMARY KEY (id, occurred_at)
) PARTITION BY RANGE (occurred_at);
CREATE TABLE IF NOT EXISTS device_events_default PARTITION OF device_events DEFAULT;
CREATE TABLE IF NOT EXISTS room_automation_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), name TEXT NOT NULL,
  trigger_event TEXT NOT NULL, conditions JSONB NOT NULL DEFAULT '{}'::jsonb, actions JSONB NOT NULL, is_active BOOLEAN NOT NULL DEFAULT true
);


-- === [Domain 45: Privacy Requests] (line 728) ===
CREATE TABLE IF NOT EXISTS privacy_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), request_no TEXT NOT NULL UNIQUE,
  request_type TEXT NOT NULL CHECK (request_type IN ('access','export','correction','erasure','withdraw_consent','objection')),
  subject_type TEXT NOT NULL CHECK (subject_type IN ('guest','employee','other')), guest_id UUID REFERENCES guests(id), employee_id UUID REFERENCES employees(id),
  contact_email TEXT, status TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received','verifying','in_progress','completed','rejected')),
  verified_at TIMESTAMPTZ, due_at DATE, handler_id UUID REFERENCES users(id), outcome JSONB, export_file_key TEXT, created_at TIMESTAMPTZ DEFAULT now(), completed_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS retention_policies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), data_category TEXT NOT NULL UNIQUE, retention_days INT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('delete','anonymise')), legal_basis TEXT, is_active BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS privacy_notice_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), version TEXT NOT NULL UNIQUE, language CHAR(2) NOT NULL DEFAULT 'en', body TEXT NOT NULL, effective_from DATE NOT NULL
);
ALTER TABLE guest_consents ADD COLUMN IF NOT EXISTS notice_version_id UUID REFERENCES privacy_notice_versions(id);
CREATE TABLE IF NOT EXISTS data_breaches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), discovered_at TIMESTAMPTZ NOT NULL, description TEXT NOT NULL, data_categories TEXT[] NOT NULL DEFAULT '{}',
  affected_count INT, severity TEXT, containment TEXT, authority_notified_at TIMESTAMPTZ, subjects_notified_at TIMESTAMPTZ, status TEXT NOT NULL DEFAULT 'open'
);


-- === [Domain 46: Other Property Types] (line 752) ===
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS property_type TEXT NOT NULL DEFAULT 'hotel' CHECK (property_type IN ('hotel','resort','hostel','villa','serviced_apartment'));
ALTER TABLE room_types ADD COLUMN IF NOT EXISTS sell_by TEXT NOT NULL DEFAULT 'room' CHECK (sell_by IN ('room','bed','unit')), ADD COLUMN IF NOT EXISTS dorm_gender TEXT CHECK (dorm_gender IN ('mixed','female','male'));
CREATE TABLE IF NOT EXISTS unit_components (
  parent_room_type_id UUID REFERENCES room_types(id), child_room_type_id UUID REFERENCES room_types(id), quantity INT NOT NULL DEFAULT 1,
  PRIMARY KEY (parent_room_type_id, child_room_type_id)
);
CREATE TABLE IF NOT EXISTS leases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), reservation_id UUID NOT NULL REFERENCES reservations(id),
  start_date DATE NOT NULL, end_date DATE, monthly_rent NUMERIC(12,2) NOT NULL, billing_day SMALLINT NOT NULL DEFAULT 1,
  security_deposit NUMERIC(12,2) NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','ended','terminated')), terms_file_key TEXT
);
CREATE TABLE IF NOT EXISTS recurring_charges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), lease_id UUID NOT NULL REFERENCES leases(id) ON DELETE CASCADE, charge_code_id UUID NOT NULL REFERENCES charge_codes(id),
  amount NUMERIC(12,2) NOT NULL, frequency TEXT NOT NULL DEFAULT 'monthly', next_run_on DATE NOT NULL, is_active BOOLEAN NOT NULL DEFAULT true
);

-- === [Domain 47: HR Extras] (line 773) ===
CREATE TABLE IF NOT EXISTS job_openings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), designation_id UUID REFERENCES designations(id),
  title TEXT NOT NULL, headcount INT NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('draft','open','on_hold','filled','closed')), closes_on DATE
);
CREATE TABLE IF NOT EXISTS candidates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, email TEXT, phone TEXT, source TEXT, resume_file_key TEXT, consent_at TIMESTAMPTZ, delete_after DATE
);
CREATE TABLE IF NOT EXISTS applications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), opening_id UUID NOT NULL REFERENCES job_openings(id), candidate_id UUID NOT NULL REFERENCES candidates(id),
  stage TEXT NOT NULL DEFAULT 'applied' CHECK (stage IN ('applied','screening','interview','offer','hired','rejected','withdrawn')),
  rating NUMERIC(3,1), employee_id UUID REFERENCES employees(id), UNIQUE (opening_id, candidate_id)
);
CREATE TABLE IF NOT EXISTS interviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), application_id UUID NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  interviewer_id UUID REFERENCES users(id), scheduled_at TIMESTAMPTZ, score NUMERIC(3,1), feedback TEXT
);
CREATE TABLE IF NOT EXISTS training_courses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, category TEXT, validity_months INT, is_mandatory BOOLEAN NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS course_requirements (course_id UUID REFERENCES training_courses(id) ON DELETE CASCADE, designation_id UUID REFERENCES designations(id), PRIMARY KEY (course_id, designation_id));
CREATE TABLE IF NOT EXISTS training_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE, course_id UUID NOT NULL REFERENCES training_courses(id),
  completed_on DATE NOT NULL, expires_on DATE, certificate_file_key TEXT, trainer TEXT, score NUMERIC(5,2)
);
CREATE INDEX IF NOT EXISTS training_expiry_idx ON training_records (expires_on);
CREATE TABLE IF NOT EXISTS review_cycles (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, starts_on DATE NOT NULL, ends_on DATE NOT NULL, status TEXT NOT NULL DEFAULT 'planned');
CREATE TABLE IF NOT EXISTS performance_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), cycle_id UUID NOT NULL REFERENCES review_cycles(id), employee_id UUID NOT NULL REFERENCES employees(id),
  reviewer_id UUID REFERENCES users(id), goals JSONB, ratings JSONB, overall NUMERIC(3,1), comments TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','acknowledged')), UNIQUE (cycle_id, employee_id)
);
CREATE TABLE IF NOT EXISTS checklist_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), employee_id UUID NOT NULL REFERENCES employees(id), run_type TEXT NOT NULL CHECK (run_type IN ('onboarding','offboarding')),
  template_id UUID REFERENCES checklist_templates(id), status TEXT NOT NULL DEFAULT 'open'
);
CREATE TABLE IF NOT EXISTS checklist_run_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), run_id UUID NOT NULL REFERENCES checklist_runs(id) ON DELETE CASCADE, title TEXT NOT NULL,
  owner_id UUID REFERENCES users(id), due_date DATE, done_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS hr_cases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), employee_id UUID NOT NULL REFERENCES employees(id), case_type TEXT NOT NULL CHECK (case_type IN ('disciplinary','grievance','investigation')),
  summary TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', outcome TEXT, handler_id UUID REFERENCES users(id), opened_on DATE NOT NULL DEFAULT CURRENT_DATE, closed_on DATE
);
CREATE TABLE IF NOT EXISTS employee_assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), employee_id UUID NOT NULL REFERENCES employees(id), item TEXT NOT NULL, identifier TEXT, issued_on DATE NOT NULL, returned_on DATE
);


-- === [Domain 48: Internal Communication, Tasks and SOP Library] (line 824) ===
CREATE TABLE IF NOT EXISTS announcements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID REFERENCES hotels(id), title TEXT NOT NULL, body TEXT NOT NULL,
  audience JSONB NOT NULL, requires_ack BOOLEAN NOT NULL DEFAULT false, publish_at TIMESTAMPTZ NOT NULL DEFAULT now(), expires_at TIMESTAMPTZ, created_by UUID REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS announcement_reads (
  announcement_id UUID REFERENCES announcements(id) ON DELETE CASCADE, user_id UUID REFERENCES users(id), read_at TIMESTAMPTZ, acknowledged_at TIMESTAMPTZ, PRIMARY KEY (announcement_id, user_id)
);
CREATE TABLE IF NOT EXISTS tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID REFERENCES hotels(id), title TEXT NOT NULL, description TEXT, assignee_id UUID REFERENCES users(id),
  due_at TIMESTAMPTZ, status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','done','cancelled')), recurrence_rule TEXT, parent_task_id UUID REFERENCES tasks(id), done_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS sop_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID REFERENCES hotels(id), title TEXT NOT NULL, category TEXT, owner_id UUID REFERENCES users(id), current_version INT NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sop_versions (
  sop_id UUID REFERENCES sop_documents(id) ON DELETE CASCADE, version INT, body TEXT, file_key TEXT, change_note TEXT, requires_reack BOOLEAN NOT NULL DEFAULT false,
  published_at TIMESTAMPTZ, published_by UUID REFERENCES users(id), PRIMARY KEY (sop_id, version)
);
CREATE TABLE IF NOT EXISTS sop_acknowledgements (sop_id UUID, version INT, user_id UUID REFERENCES users(id), acknowledged_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (sop_id, version, user_id));


-- === [Domain 49: Document and Print Templates] (line 848) ===
CREATE TABLE IF NOT EXISTS document_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID REFERENCES hotels(id), doc_type TEXT NOT NULL, language CHAR(2) NOT NULL DEFAULT 'en',
  format TEXT NOT NULL CHECK (format IN ('pdf_a4','pdf_a5','thermal_80','thermal_58','label')), content TEXT NOT NULL, css TEXT, version INT NOT NULL DEFAULT 1,
  is_active BOOLEAN NOT NULL DEFAULT true, published_by UUID REFERENCES users(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS doc_templates_uq ON document_templates (COALESCE(hotel_id, '00000000-0000-0000-0000-000000000000'), doc_type, language, format, version);
CREATE TABLE IF NOT EXISTS printers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), name TEXT NOT NULL, printer_type TEXT NOT NULL CHECK (printer_type IN ('a4','thermal','label')),
  location TEXT, agent_id UUID REFERENCES lock_agents(id), is_active BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS print_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), printer_id UUID NOT NULL REFERENCES printers(id), doc_type TEXT NOT NULL,
  ref_type TEXT, ref_id TEXT, rendered_key TEXT, status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','printed','failed')), copies SMALLINT NOT NULL DEFAULT 1,
  requested_by UUID REFERENCES users(id), created_at TIMESTAMPTZ DEFAULT now()
);


-- === [Domain 50: Payment Hardware and Terminal Reconciliation] (line 868) ===
CREATE TABLE IF NOT EXISTS payment_terminals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), outlet_id UUID REFERENCES outlets(id), provider TEXT NOT NULL,
  serial_no TEXT NOT NULL UNIQUE, label TEXT, status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','lost'))
);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS terminal_id UUID REFERENCES payment_terminals(id);
CREATE TABLE IF NOT EXISTS settlement_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID NOT NULL REFERENCES hotels(id), provider TEXT NOT NULL, provider_batch_id TEXT NOT NULL,
  settled_on DATE NOT NULL, gross NUMERIC(14,2) NOT NULL, fees NUMERIC(14,2) NOT NULL DEFAULT 0, net NUMERIC(14,2) NOT NULL, status TEXT NOT NULL DEFAULT 'imported', UNIQUE (provider, provider_batch_id)
);
CREATE TABLE IF NOT EXISTS settlement_lines (
  id BIGSERIAL PRIMARY KEY, batch_id UUID NOT NULL REFERENCES settlement_batches(id) ON DELETE CASCADE, provider_txn_ref TEXT NOT NULL, amount NUMERIC(12,2) NOT NULL, fee NUMERIC(12,2) NOT NULL DEFAULT 0,
  payment_id UUID REFERENCES payments(id), match_status TEXT NOT NULL DEFAULT 'unmatched' CHECK (match_status IN ('unmatched','matched','amount_diff','missing_payment'))
);
CREATE TABLE IF NOT EXISTS chargebacks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), payment_id UUID NOT NULL REFERENCES payments(id), reason_code TEXT, amount NUMERIC(12,2) NOT NULL,
  respond_by DATE, status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','responded','won','lost')), evidence_keys TEXT[] NOT NULL DEFAULT '{}'
);

-- === [Domain 51: Downtime Procedures and Business Continuity] (line 890) ===
CREATE TABLE IF NOT EXISTS downtime_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID REFERENCES hotels(id), scope TEXT NOT NULL CHECK (scope IN ('system','internet','payments','channel','power')),
  started_at TIMESTAMPTZ NOT NULL, ended_at TIMESTAMPTZ, declared_by UUID REFERENCES users(id), notes TEXT, reconciled_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS late_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), downtime_id UUID NOT NULL REFERENCES downtime_events(id), entry_type TEXT NOT NULL, occurred_at TIMESTAMPTZ NOT NULL,
  payload JSONB NOT NULL, paper_ref TEXT, entered_by UUID REFERENCES users(id), status TEXT NOT NULL DEFAULT 'entered' CHECK (status IN ('entered','verified','rejected'))
);
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS entered_late BOOLEAN NOT NULL DEFAULT false;

-- === [Domain 53: Multi-tenancy (decide before you build further)] (line 922) ===
CREATE TABLE IF NOT EXISTS tenants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, slug TEXT UNIQUE NOT NULL,
  status TEXT NOT NULL DEFAULT 'trial' CHECK (status IN ('trial','active','suspended','closed')), region TEXT, created_at TIMESTAMPTZ DEFAULT now()
);
CREATE TABLE IF NOT EXISTS plans (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), code TEXT UNIQUE NOT NULL, name TEXT NOT NULL, limits JSONB NOT NULL, price_monthly NUMERIC(12,2));
CREATE TABLE IF NOT EXISTS subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID NOT NULL REFERENCES tenants(id), plan_id UUID NOT NULL REFERENCES plans(id),
  status TEXT NOT NULL DEFAULT 'active', current_period_end DATE, external_ref TEXT
);
CREATE TABLE IF NOT EXISTS usage_records (tenant_id UUID NOT NULL REFERENCES tenants(id), metric TEXT NOT NULL, period TEXT NOT NULL, quantity BIGINT NOT NULL DEFAULT 0, PRIMARY KEY (tenant_id, metric, period));

-- [Domain 53] Multi-tenancy RLS (UNCOMMENT ONLY when enabling SaaS multi-tenant mode
-- and after backfilling hotels.tenant_id + setting app.tenant_id in every transaction)
-- ALTER TABLE hotels ADD COLUMN IF NOT EXISTS tenant_id UUID NOT NULL REFERENCES tenants(id);
-- ALTER TABLE hotels ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE hotels FORCE ROW LEVEL SECURITY;
-- CREATE POLICY tenant_isolation ON hotels USING (tenant_id = current_setting('app.tenant_id', true)::uuid);



-- === [Domain 54: Mobile Apps and Offline] (line 943) ===
CREATE TABLE IF NOT EXISTS change_log (
  id BIGSERIAL PRIMARY KEY, hotel_id UUID NOT NULL, entity_type TEXT NOT NULL, entity_id UUID NOT NULL,
  op TEXT NOT NULL CHECK (op IN ('upsert','delete')), changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS change_log_hotel_idx ON change_log (hotel_id, id);
CREATE TABLE IF NOT EXISTS devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, device_label TEXT, platform TEXT,
  push_token TEXT, last_sync_cursor BIGINT NOT NULL DEFAULT 0, last_seen_at TIMESTAMPTZ, revoked_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS processed_client_actions (client_action_id UUID PRIMARY KEY, user_id UUID NOT NULL, result JSONB, processed_at TIMESTAMPTZ DEFAULT now());


-- === [Domain 55: Languages and Currencies] (line 958) ===
CREATE TABLE IF NOT EXISTS languages (code CHAR(2) PRIMARY KEY, name TEXT NOT NULL, is_rtl BOOLEAN NOT NULL DEFAULT false, is_active BOOLEAN NOT NULL DEFAULT true);
CREATE TABLE IF NOT EXISTS translations (
  entity_type TEXT NOT NULL, entity_id UUID NOT NULL, field TEXT NOT NULL, language CHAR(2) NOT NULL REFERENCES languages(code), text TEXT NOT NULL,
  updated_by UUID REFERENCES users(id), PRIMARY KEY (entity_type, entity_id, field, language)
);
CREATE TABLE IF NOT EXISTS currencies (code CHAR(3) PRIMARY KEY, name TEXT NOT NULL, symbol TEXT, decimal_places SMALLINT NOT NULL DEFAULT 2, is_active BOOLEAN NOT NULL DEFAULT true);


-- === [Domain 56: File and Document Service] (line 969) ===
CREATE TABLE IF NOT EXISTS files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID REFERENCES hotels(id), owner_type TEXT NOT NULL, owner_id TEXT NOT NULL,
  storage_key TEXT NOT NULL UNIQUE, original_name TEXT NOT NULL, mime_type TEXT NOT NULL, size_bytes BIGINT NOT NULL, sha256 TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','scanning','ready','infected','rejected','deleted')),
  classification TEXT NOT NULL DEFAULT 'internal' CHECK (classification IN ('public','internal','confidential')),
  retention_until DATE, uploaded_by UUID REFERENCES users(id), created_at TIMESTAMPTZ DEFAULT now(), deleted_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS files_owner_idx ON files (owner_type, owner_id);
CREATE INDEX IF NOT EXISTS files_retention_idx ON files (retention_until) WHERE deleted_at IS NULL;


-- === [Domain 57: Search] (line 982) ===
CREATE TABLE IF NOT EXISTS search_documents (
  entity_type TEXT NOT NULL, entity_id UUID NOT NULL, hotel_id UUID, title TEXT NOT NULL, subtitle TEXT, keywords TEXT,
  required_permission TEXT NOT NULL, tsv TSVECTOR, boost SMALLINT NOT NULL DEFAULT 0, updated_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (entity_type, entity_id)
);
CREATE INDEX IF NOT EXISTS search_tsv_idx ON search_documents USING gin (tsv);
CREATE INDEX IF NOT EXISTS search_trgm_idx ON search_documents USING gin (lower(title || ' ' || coalesce(keywords,'')) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS search_hotel_idx ON search_documents (hotel_id);


-- === [Domain 58: Observability, Backup and Disaster Recovery] (line 1002) ===
CREATE TABLE IF NOT EXISTS job_runs (
  id BIGSERIAL PRIMARY KEY, job_name TEXT NOT NULL, hotel_id UUID, started_at TIMESTAMPTZ NOT NULL DEFAULT now(), finished_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','succeeded','failed','skipped')), processed INT, error TEXT
);
CREATE INDEX IF NOT EXISTS job_runs_idx ON job_runs (job_name, started_at DESC);
CREATE TABLE IF NOT EXISTS system_alerts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hotel_id UUID, alert_key TEXT NOT NULL, severity TEXT NOT NULL, message TEXT NOT NULL,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(), resolved_at TIMESTAMPTZ, acknowledged_by UUID REFERENCES users(id)
);

-- === [Domain 60: Public API and Developer Portal] (line 1028) ===
CREATE TABLE IF NOT EXISTS api_clients (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, client_id TEXT NOT NULL UNIQUE, secret_hash TEXT NOT NULL,
  scopes TEXT[] NOT NULL, hotel_ids UUID[] NOT NULL DEFAULT '{}', rate_limit_per_min INT NOT NULL DEFAULT 120,
  environment TEXT NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox','production')), is_active BOOLEAN NOT NULL DEFAULT true, created_by UUID REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS api_usage_daily (client_id UUID REFERENCES api_clients(id) ON DELETE CASCADE, usage_date DATE, endpoint TEXT, calls BIGINT NOT NULL DEFAULT 0, errors BIGINT NOT NULL DEFAULT 0, PRIMARY KEY (client_id, usage_date, endpoint));

-- === [Domain 61: Data Warehouse and AI] (line 1045) ===
CREATE TABLE IF NOT EXISTS ai_audit_log (
  id BIGSERIAL PRIMARY KEY, feature TEXT NOT NULL, user_id UUID REFERENCES users(id), hotel_id UUID, model TEXT NOT NULL,
  input_hash TEXT, output_ref TEXT, tokens_in INT, tokens_out INT, approved_by UUID REFERENCES users(id), created_at TIMESTAMPTZ DEFAULT now()
);
CREATE TABLE IF NOT EXISTS warehouse_sync_state (source TEXT PRIMARY KEY, last_cursor BIGINT NOT NULL DEFAULT 0, last_run_at TIMESTAMPTZ, status TEXT NOT NULL DEFAULT 'ok');

-- === [Domain 62: Certifications and Data Residency] (line 1055) ===
CREATE TABLE IF NOT EXISTS access_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), period TEXT NOT NULL, hotel_id UUID REFERENCES hotels(id), status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','completed')),
  created_at TIMESTAMPTZ DEFAULT now(), completed_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS access_review_items (
  review_id UUID REFERENCES access_reviews(id) ON DELETE CASCADE, user_id UUID REFERENCES users(id), role_summary JSONB NOT NULL,
  reviewer_id UUID REFERENCES users(id), decision TEXT CHECK (decision IN ('keep','remove','reduce')), decided_at TIMESTAMPTZ, PRIMARY KEY (review_id, user_id)
);
CREATE TABLE IF NOT EXISTS subprocessors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, purpose TEXT NOT NULL, data_categories TEXT[] NOT NULL DEFAULT '{}',
  region TEXT, contract_file_key TEXT, reviewed_on DATE, is_active BOOLEAN NOT NULL DEFAULT true
);

-- Post-create safe FK & supporting indexes
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fiscal_periods_legal_entity_fkey') THEN
    ALTER TABLE fiscal_periods ADD CONSTRAINT fiscal_periods_legal_entity_fkey FOREIGN KEY (legal_entity_id) REFERENCES legal_entities(id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ap_payments_bank_account_fkey') THEN
    ALTER TABLE ap_payments ADD CONSTRAINT ap_payments_bank_account_fkey FOREIGN KEY (bank_account_id) REFERENCES bank_accounts(id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ar_receipts_bank_account_fkey') THEN
    ALTER TABLE ar_receipts ADD CONSTRAINT ar_receipts_bank_account_fkey FOREIGN KEY (bank_account_id) REFERENCES bank_accounts(id);
  END IF;
END $$;

-- Supporting indexes on foreign keys / hotel_id columns
CREATE INDEX IF NOT EXISTS ap_bills_hotel_idx ON ap_bills (hotel_id, status);
CREATE INDEX IF NOT EXISTS ap_payments_hotel_idx ON ap_payments (hotel_id);
CREATE INDEX IF NOT EXISTS ar_receipts_hotel_idx ON ar_receipts (hotel_id);
CREATE INDEX IF NOT EXISTS journal_entries_hotel_date_idx ON journal_entries (hotel_id, entry_date DESC);
CREATE INDEX IF NOT EXISTS stored_value_hotel_idx ON stored_value_accounts (hotel_id, status);
CREATE INDEX IF NOT EXISTS leads_hotel_stage_idx ON leads (hotel_id, stage);
CREATE INDEX IF NOT EXISTS contracts_hotel_status_idx ON contracts (hotel_id, status);
CREATE INDEX IF NOT EXISTS cases_hotel_status_idx ON cases (hotel_id, status);
CREATE INDEX IF NOT EXISTS relocations_hotel_idx ON relocations (hotel_id, status);
CREATE INDEX IF NOT EXISTS service_bookings_hotel_idx ON service_bookings (hotel_id, status);
CREATE INDEX IF NOT EXISTS laundry_orders_hotel_idx ON laundry_orders (hotel_id, status);
CREATE INDEX IF NOT EXISTS appointments_hotel_idx ON appointments (hotel_id, starts_at);
CREATE INDEX IF NOT EXISTS incidents_hotel_status_idx ON incidents (hotel_id, status);
CREATE INDEX IF NOT EXISTS audits_hotel_idx ON audits (hotel_id, status);
CREATE INDEX IF NOT EXISTS projects_hotel_idx ON projects (hotel_id, status);
CREATE INDEX IF NOT EXISTS privacy_requests_status_idx ON privacy_requests (status, due_at);
CREATE INDEX IF NOT EXISTS tasks_hotel_assignee_idx ON tasks (hotel_id, assignee_id, status);
CREATE INDEX IF NOT EXISTS announcements_hotel_idx ON announcements (hotel_id, publish_at DESC);
CREATE INDEX IF NOT EXISTS settlement_batches_hotel_idx ON settlement_batches (hotel_id, settled_on DESC);
CREATE INDEX IF NOT EXISTS downtime_events_hotel_idx ON downtime_events (hotel_id, started_at DESC);
