import { z } from 'zod';
import { UUID_REGEX, isValidCurrencyCode, isValidDate } from '../../common/validation.js';

const uuid = z.string().regex(UUID_REGEX, 'Invalid UUID');
const dateStr = z.string().refine(isValidDate, 'Invalid date');
const currency = z.string().toUpperCase().refine(isValidCurrencyCode, 'Invalid currency');
const money = z.number().finite();

// Domain 26
export const createCompetitorSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  starRating: z.number().int().min(1).max(5).optional(),
  weight: z.number().positive().max(10).default(1),
});

export const recordCompetitorRateSchema = z.strictObject({
  stayDate: dateStr,
  observedOn: dateStr,
  roomCategory: z.string().trim().min(1).max(60).default('standard'),
  rate: money.nonnegative().nullable().optional(),
  currencyCode: currency.optional(),
  soldOut: z.boolean().default(false),
});

export const createMarketEventSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  fromDate: dateStr,
  toDate: dateStr,
  demandImpact: z.number().int().min(-5).max(5).default(0),
}).refine((v) => v.toDate >= v.fromDate, 'toDate must be >= fromDate');

export const createPricingRuleSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  priority: z.number().int().default(0),
  conditions: z.record(z.string(), z.unknown()),
  action: z.record(z.string(), z.unknown()),
  floorRate: money.nonnegative().nullable().optional(),
  ceilingRate: money.nonnegative().nullable().optional(),
  maxChangePercent: z.number().positive().max(100).nullable().optional(),
});

export const createRateRecommendationSchema = z.strictObject({
  roomTypeId: uuid,
  ratePlanId: uuid,
  stayDate: dateStr,
  currentRate: money.nonnegative().optional(),
  suggestedRate: money.positive(),
  reason: z.record(z.string(), z.unknown()).optional(),
});

// Domain 27
export const createLeadSchema = z.strictObject({
  companyId: uuid.nullable().optional(),
  contactName: z.string().trim().min(1).max(160),
  email: z.string().trim().email().optional(),
  phone: z.string().trim().max(40).optional(),
  source: z.string().trim().max(80).optional(),
  expectedValue: money.nonnegative().optional(),
  expectedDate: dateStr.optional(),
  ownerId: uuid.nullable().optional(),
});

export const updateLeadStageSchema = z.strictObject({
  stage: z.enum(['new', 'contacted', 'proposal', 'negotiation', 'won', 'lost']),
  lostReason: z.string().trim().max(300).optional(),
});

export const createSalesActivitySchema = z.strictObject({
  leadId: uuid.nullable().optional(),
  companyId: uuid.nullable().optional(),
  activityType: z.enum(['call', 'meeting', 'email', 'task', 'site_visit']),
  dueAt: z.string().datetime().optional(),
  notes: z.string().trim().max(1000).optional(),
});

export const createAgentSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  agentType: z.string().trim().max(60).default('travel_agent'),
  taxRegistrationNo: z.string().trim().max(80).optional(),
  vendorId: uuid.nullable().optional(),
  defaultCommissionPercent: z.number().min(0).max(50).default(0),
});

export const createContractSchema = z.strictObject({
  companyId: uuid.nullable().optional(),
  agentId: uuid.nullable().optional(),
  validFrom: dateStr,
  validTo: dateStr,
  ratePlanId: uuid.nullable().optional(),
  discountPercent: z.number().min(0).max(100).optional(),
  commissionPercent: z.number().min(0).max(50).optional(),
  commissionBasis: z.enum(['net', 'gross']).default('net'),
  paymentTermsDays: z.number().int().min(0).max(180).default(0),
  allotment: z.record(z.string(), z.unknown()).optional(),
  terms: z.string().trim().max(4000).optional(),
  fileKey: z.string().trim().max(300).optional(),
}).refine((v) => v.validTo >= v.validFrom, 'validTo must be >= validFrom');

export const createProposalSchema = z.strictObject({
  leadId: uuid,
  items: z.array(z.record(z.string(), z.unknown())).min(1),
  total: money.nonnegative(),
  validUntil: dateStr.optional(),
});

// Domain 28
const ALLOWED_SEGMENT_KEYS = new Set(['vip_level_min', 'nationality', 'tag', 'min_stays']);
export const createSegmentSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  rules: z.record(z.string(), z.unknown()).refine(
    (obj) => Object.keys(obj).every((k) => ALLOWED_SEGMENT_KEYS.has(k)),
    'Unknown segment rule field'
  ),
});

export const createCampaignSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  channel: z.enum(['email', 'sms', 'whatsapp']),
  templateId: uuid.nullable().optional(),
  segmentId: uuid.nullable().optional(),
  promoCode: z.string().trim().max(60).optional(),
  scheduledFor: z.string().datetime().optional(),
  campaignType: z.enum(['one_off', 'automation']).default('one_off'),
  triggerEvent: z.string().trim().max(120).optional(),
});

// Domain 29
export const createUpsellOfferSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  offerType: z.enum(['room_upgrade', 'early_checkin', 'late_checkout', 'package', 'addon']),
  conditions: z.record(z.string(), z.unknown()).default({}),
  priceMode: z.enum(['fixed', 'differential']).default('fixed'),
  price: money.nonnegative(),
  fromRoomTypeId: uuid.nullable().optional(),
  toRoomTypeId: uuid.nullable().optional(),
  chargeCodeId: uuid.nullable().optional(),
  capacityPerDay: z.number().int().positive().nullable().optional(),
  validFrom: dateStr.optional(),
  validTo: dateStr.optional(),
});

export const createUpsellOrderSchema = z.strictObject({
  offerId: uuid,
  reservationId: uuid,
  channel: z.enum(['pre_arrival', 'portal', 'front_desk', 'pos']),
  price: money.nonnegative(),
});

// Domain 30
export const upsertHallLayoutSchema = z.strictObject({
  layout: z.string().trim().min(1).max(80),
  capacity: z.number().int().positive(),
});

export const createEventEquipmentSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  quantity: z.number().int().positive(),
  dailyRate: money.nonnegative().default(0),
});

export const bookEventEquipmentSchema = z.strictObject({
  equipmentId: uuid,
  quantity: z.number().int().positive(),
});

export const createEventAgendaItemSchema = z.strictObject({
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
  title: z.string().trim().min(1).max(200),
  serviceType: z.string().trim().max(80).optional(),
  menuPackage: z.record(z.string(), z.unknown()).optional(),
  notes: z.string().trim().max(1000).optional(),
});
