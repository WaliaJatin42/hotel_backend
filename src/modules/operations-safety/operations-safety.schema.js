import { z } from 'zod';
import { UUID_REGEX, isValidCurrencyCode, isValidDate } from '../../common/validation.js';

const uuid = z.string().regex(UUID_REGEX, 'Invalid UUID');
const dateStr = z.string().refine(isValidDate, 'Invalid date');
const currency = z.string().toUpperCase().refine(isValidCurrencyCode, 'Invalid currency');
const money = z.number().finite();

// Domain 39
export const createIncidentSchema = z.strictObject({
  incidentType: z.enum(['theft', 'injury', 'fire', 'medical', 'damage', 'security', 'disturbance', 'other']),
  severity: z.enum(['low', 'medium', 'high', 'critical']).default('medium'),
  occurredAt: z.string().datetime(),
  location: z.string().trim().max(160).optional(),
  roomId: uuid.nullable().optional(),
  description: z.string().trim().min(1).max(4000),
  involved: z.array(z.record(z.string(), z.unknown())).default([]),
  evidenceKeys: z.array(z.string().trim().max(300)).default([]),
  policeReportNo: z.string().trim().max(80).optional(),
  isConfidential: z.boolean().default(false),
});
export const createVisitorLogSchema = z.strictObject({
  visitorName: z.string().trim().min(1).max(160),
  idLast4: z.string().trim().max(4).optional(),
  hostStayId: uuid.nullable().optional(),
  hostEmployeeId: uuid.nullable().optional(),
  purpose: z.string().trim().max(240).optional(),
  badgeNo: z.string().trim().max(40).optional(),
});
export const createPermitSchema = z.strictObject({
  permitType: z.string().trim().min(1).max(120),
  authority: z.string().trim().max(160).optional(),
  permitNo: z.string().trim().max(80).optional(),
  issuedOn: dateStr.optional(),
  expiresOn: dateStr,
  reminderDays: z.array(z.number().int().positive()).default([90, 30, 7]),
  fileKey: z.string().trim().max(300).optional(),
  ownerId: uuid.nullable().optional(),
});
export const createEmergencyDrillSchema = z.strictObject({
  drillType: z.string().trim().min(1).max(120),
  heldOn: dateStr,
  participants: z.number().int().nonnegative().optional(),
  findings: z.string().trim().max(2000).optional(),
  nextDue: dateStr.optional(),
});

// Domain 40
export const createTempPointSchema = z.strictObject({
  outletId: uuid.nullable().optional(),
  name: z.string().trim().min(1).max(120),
  pointType: z.string().trim().min(1).max(60),
  minC: z.number().finite(),
  maxC: z.number().finite(),
  checkEveryMinutes: z.number().int().positive().default(240),
});
export const logTemperatureSchema = z.strictObject({
  readingC: z.number().finite(),
  source: z.enum(['manual', 'sensor']).default('manual'),
  correctiveAction: z.string().trim().max(500).optional(),
});
export const upsertAllergenSchema = z.strictObject({
  menuItemId: uuid,
  allergen: z.string().trim().min(1).max(60),
});
export const createPestVisitSchema = z.strictObject({
  vendorId: uuid.nullable().optional(),
  visitedOn: dateStr,
  findings: z.string().trim().max(1000).optional(),
  treatment: z.string().trim().max(1000).optional(),
  reportFileKey: z.string().trim().max(300).optional(),
  nextVisit: dateStr.optional(),
});

// Domain 41
export const createChecklistTemplateSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  category: z.string().trim().min(1).max(80),
  version: z.number().int().positive().default(1),
  definition: z.record(z.string(), z.unknown()),
  passScore: z.number().min(0).max(100).optional(),
});
export const createAuditSchema = z.strictObject({
  templateId: uuid,
  templateVersion: z.number().int().positive().default(1),
  area: z.string().trim().max(120).optional(),
  roomId: uuid.nullable().optional(),
});
export const submitAuditResponseSchema = z.strictObject({
  questionKey: z.string().trim().min(1).max(80),
  answer: z.unknown(),
  score: z.number().finite().optional(),
  isCriticalFail: z.boolean().default(false),
  comment: z.string().trim().max(500).optional(),
  photoKeys: z.array(z.string().trim().max(300)).default([]),
});

// Domain 42
export const createVendorContractSchema = z.strictObject({
  vendorId: uuid,
  contractType: z.string().trim().min(1).max(80),
  title: z.string().trim().min(1).max(200),
  startDate: dateStr,
  endDate: dateStr,
  annualValue: money.nonnegative().optional(),
  currencyCode: currency.optional(),
  autoRenew: z.boolean().default(false),
  noticeDays: z.number().int().min(0).default(60),
  sla: z.record(z.string(), z.unknown()).optional(),
  fileKey: z.string().trim().max(300).optional(),
});
export const createVendorReviewSchema = z.strictObject({
  vendorId: uuid,
  period: z.string().trim().min(1).max(40),
  scores: z.record(z.string(), z.number().finite()),
  overall: z.number().min(0).max(10),
  comment: z.string().trim().max(1000).optional(),
});

// Domain 43
export const createProjectSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  projectType: z.string().trim().max(80).default('renovation'),
  budget: money.nonnegative(),
  startDate: dateStr.optional(),
  endDate: dateStr.optional(),
  managerId: uuid.nullable().optional(),
});
export const createProjectCostSchema = z.strictObject({
  category: z.string().trim().min(1).max(80),
  vendorId: uuid.nullable().optional(),
  description: z.string().trim().max(500).optional(),
  amount: money.positive(),
  apBillId: uuid.nullable().optional(),
  incurredOn: dateStr,
});

// Domain 44
export const createMeterSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  meterType: z.enum(['electricity', 'water', 'gas', 'diesel', 'solar']),
  location: z.string().trim().max(160).optional(),
  roomId: uuid.nullable().optional(),
  unit: z.string().trim().min(1).max(20),
  multiplier: z.number().positive().default(1),
});
export const recordMeterReadingSchema = z.strictObject({
  reading: z.number().finite().nonnegative(),
  readAt: z.string().datetime().optional(),
  source: z.string().trim().max(40).default('manual'),
  isReset: z.boolean().default(false),
});
export const createIotDeviceSchema = z.strictObject({
  roomId: uuid.nullable().optional(),
  deviceType: z.string().trim().min(1).max(80),
  vendor: z.string().trim().max(80).optional(),
  externalId: z.string().trim().min(1).max(120),
});
export const recordDeviceEventSchema = z.strictObject({
  eventType: z.string().trim().min(1).max(80),
  value: z.record(z.string(), z.unknown()).optional(),
  occurredAt: z.string().datetime().optional(),
});

// Domain 45
export const createPrivacyRequestSchema = z.strictObject({
  requestType: z.enum(['access', 'export', 'correction', 'erasure', 'withdraw_consent', 'objection']),
  subjectType: z.enum(['guest', 'employee', 'other']),
  guestId: uuid.nullable().optional(),
  employeeId: uuid.nullable().optional(),
  contactEmail: z.string().trim().email().optional(),
  dueAt: dateStr.optional(),
});
export const upsertRetentionPolicySchema = z.strictObject({
  dataCategory: z.string().trim().min(1).max(80),
  retentionDays: z.number().int().positive(),
  action: z.enum(['delete', 'anonymise']),
  legalBasis: z.string().trim().max(200).optional(),
});
export const createDataBreachSchema = z.strictObject({
  discoveredAt: z.string().datetime(),
  description: z.string().trim().min(1).max(2000),
  dataCategories: z.array(z.string().trim().max(80)).default([]),
  affectedCount: z.number().int().nonnegative().optional(),
  severity: z.string().trim().max(40).optional(),
  containment: z.string().trim().max(1000).optional(),
});

// Domain 46
export const upsertUnitComponentSchema = z.strictObject({
  parentRoomTypeId: uuid,
  childRoomTypeId: uuid,
  quantity: z.number().int().positive().default(1),
});
export const createLeaseSchema = z.strictObject({
  reservationId: uuid,
  startDate: dateStr,
  endDate: dateStr.nullable().optional(),
  monthlyRent: money.positive(),
  billingDay: z.number().int().min(1).max(28).default(1),
  securityDeposit: money.nonnegative().default(0),
  termsFileKey: z.string().trim().max(300).optional(),
});
export const createRecurringChargeSchema = z.strictObject({
  leaseId: uuid,
  chargeCodeId: uuid,
  amount: money.positive(),
  frequency: z.string().trim().max(40).default('monthly'),
  nextRunOn: dateStr,
});
