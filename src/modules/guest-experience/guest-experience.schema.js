import { z } from 'zod';
import { UUID_REGEX, isValidDate } from '../../common/validation.js';

const uuid = z.string().regex(UUID_REGEX, 'Invalid UUID');
const dateStr = z.string().refine(isValidDate, 'Invalid date');
const money = z.number().finite();

// Domain 31
export const createPortalLinkSchema = z.strictObject({
  reservationId: uuid,
  scopes: z.array(z.enum(['view', 'precheckin', 'request', 'bill'])).default(['view', 'precheckin', 'request']),
  expiresAt: z.string().datetime(),
});
export const submitPreCheckinSchema = z.strictObject({
  data: z.record(z.string(), z.unknown()),
  idDocumentIds: z.array(uuid).default([]),
});
export const createConversationSchema = z.strictObject({
  guestId: uuid.nullable().optional(),
  reservationId: uuid.nullable().optional(),
  channel: z.enum(['sms', 'whatsapp', 'email', 'web_chat', 'app']),
  externalRef: z.string().trim().max(160).optional(),
});
export const sendConversationMessageSchema = z.strictObject({
  direction: z.enum(['in', 'out']).default('out'),
  body: z.string().trim().min(1).max(4000),
  attachments: z.array(z.record(z.string(), z.unknown())).optional(),
});
export const createRoomQrSchema = z.strictObject({
  roomId: uuid,
  purpose: z.string().trim().max(60).default('services'),
});

// Domain 32
export const createReviewSourceSchema = z.strictObject({
  platform: z.string().trim().min(1).max(80),
  externalId: z.string().trim().max(120).optional(),
  credentials: z.record(z.string(), z.unknown()).optional(),
});
export const createReviewSchema = z.strictObject({
  sourceId: uuid,
  externalReviewId: z.string().trim().min(1).max(120),
  rating: z.number().min(0).max(10).optional(),
  title: z.string().trim().max(240).optional(),
  body: z.string().trim().max(4000).optional(),
  language: z.string().trim().length(2).optional(),
  reviewerName: z.string().trim().max(160).optional(),
  reviewedAt: z.string().datetime().optional(),
  sentiment: z.enum(['positive', 'neutral', 'negative']).optional(),
  topics: z.array(z.string().trim().max(60)).default([]),
});
export const createReviewResponseSchema = z.strictObject({
  body: z.string().trim().min(1).max(4000),
});

// Domain 33
export const createCaseSchema = z.strictObject({
  guestId: uuid.nullable().optional(),
  stayId: uuid.nullable().optional(),
  roomId: uuid.nullable().optional(),
  source: z.string().trim().min(1).max(60),
  category: z.string().trim().min(1).max(80),
  severity: z.enum(['low', 'medium', 'high', 'critical']).default('medium'),
  description: z.string().trim().min(1).max(2000),
  ownerId: uuid.nullable().optional(),
  slaDueAt: z.string().datetime().optional(),
});
export const updateCaseSchema = z.strictObject({
  status: z.enum(['open', 'investigating', 'awaiting_guest', 'resolved', 'closed']).optional(),
  ownerId: uuid.nullable().optional(),
  rootCause: z.string().trim().max(1000).optional(),
  resolution: z.string().trim().max(1000).optional(),
  compensationType: z.string().trim().max(80).optional(),
  compensationAmount: money.nonnegative().optional(),
});

// Domain 34
export const createPartnerHotelSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  phone: z.string().trim().max(40).optional(),
  email: z.string().trim().email().optional(),
  agreedRate: money.nonnegative().optional(),
  distanceKm: z.number().nonnegative().optional(),
});
export const createRelocationSchema = z.strictObject({
  reservationId: uuid,
  partnerHotelId: uuid.nullable().optional(),
  reason: z.string().trim().min(1).max(500),
  nights: z.number().int().positive(),
  partnerCost: money.nonnegative().optional(),
  transportCost: money.nonnegative().optional(),
  compensation: z.record(z.string(), z.unknown()).optional(),
});

// Domain 35
export const createConciergeServiceSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  serviceType: z.enum(['airport_transfer', 'taxi', 'tour', 'car_rental', 'parking', 'valet', 'other']),
  price: money.nonnegative(),
  vendorId: uuid.nullable().optional(),
  vendorCost: money.nonnegative().optional(),
  chargeCodeId: uuid.nullable().optional(),
  leadHours: z.number().int().min(0).default(0),
});
export const createServiceBookingSchema = z.strictObject({
  serviceId: uuid,
  stayId: uuid.nullable().optional(),
  guestId: uuid.nullable().optional(),
  scheduledAt: z.string().datetime(),
  pickup: z.string().trim().max(240).optional(),
  dropoff: z.string().trim().max(240).optional(),
  passengers: z.number().int().positive().default(1),
  price: money.nonnegative().optional(),
  cost: money.nonnegative().optional(),
});
export const createParkingSlotSchema = z.strictObject({
  slotNo: z.string().trim().min(1).max(40),
  slotType: z.string().trim().max(60).optional(),
});
export const createParkingAssignmentSchema = z.strictObject({
  slotId: uuid,
  stayId: uuid.nullable().optional(),
  plateNo: z.string().trim().min(1).max(40),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
});

// Domain 36
export const createLaundryItemTypeSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  washPrice: money.nonnegative().optional(),
  pressPrice: money.nonnegative().optional(),
  dryCleanPrice: money.nonnegative().optional(),
  expressMultiplier: z.number().positive().default(1.5),
});
export const createLaundryOrderSchema = z.strictObject({
  orderKind: z.enum(['guest', 'house']).default('guest'),
  stayId: uuid.nullable().optional(),
  roomId: uuid.nullable().optional(),
  serviceLevel: z.enum(['regular', 'express']).default('regular'),
  dueAt: z.string().datetime().optional(),
  items: z.array(z.strictObject({
    itemTypeId: uuid,
    tagNo: z.string().trim().max(60).optional(),
    service: z.string().trim().min(1).max(40),
    quantity: z.number().int().positive(),
    unitPrice: money.nonnegative(),
    notes: z.string().trim().max(300).optional(),
  })).min(1),
});
export const createLaundryClaimSchema = z.strictObject({
  claimType: z.enum(['damage', 'loss']),
  description: z.string().trim().max(1000).optional(),
  photoKeys: z.array(z.string().trim().max(300)).default([]),
  amount: money.nonnegative().optional(),
});

// Domain 37
export const createWellnessServiceSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  durationMinutes: z.number().int().positive(),
  bufferMinutes: z.number().int().min(0).default(0),
  price: money.nonnegative(),
  requiredSkill: z.string().trim().max(80).optional(),
  capacity: z.number().int().positive().default(1),
  chargeCodeId: uuid.nullable().optional(),
});
export const createWellnessResourceSchema = z.strictObject({
  resourceType: z.enum(['therapist', 'room', 'equipment', 'court']),
  name: z.string().trim().min(1).max(160),
  skills: z.array(z.string().trim().max(60)).default([]),
  employeeId: uuid.nullable().optional(),
});
export const createAppointmentSchema = z.strictObject({
  serviceId: uuid,
  guestId: uuid.nullable().optional(),
  stayId: uuid.nullable().optional(),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
  price: money.nonnegative().optional(),
  resourceIds: z.array(uuid).default([]),
});
export const createMembershipSchema = z.strictObject({
  guestId: uuid,
  planName: z.string().trim().min(1).max(120),
  validFrom: dateStr,
  validTo: dateStr,
  visitsTotal: z.number().int().positive().nullable().optional(),
});

// Domain 38
export const upsertBarcodeSchema = z.strictObject({
  barcode: z.string().trim().min(1).max(80),
  menuItemId: uuid,
  stockItemId: uuid.nullable().optional(),
});
export const createPosReturnSchema = z.strictObject({
  originalOrderId: uuid,
  items: z.array(z.record(z.string(), z.unknown())).min(1),
  refundAmount: money.nonnegative(),
  reason: z.string().trim().min(1).max(400),
});
