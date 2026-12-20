import { z } from 'zod';
import { UUID_REGEX, isValidDate } from '../../common/validation.js';

const uuid = z.string().regex(UUID_REGEX, 'Invalid UUID');
const dateStr = z.string().refine(isValidDate, 'Invalid date');
const money = z.number().finite();

// Domain 47
export const createJobOpeningSchema = z.strictObject({
  designationId: uuid.nullable().optional(),
  title: z.string().trim().min(1).max(160),
  headcount: z.number().int().positive().default(1),
  closesOn: dateStr.optional(),
});
export const createCandidateSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  email: z.string().trim().email().optional(),
  phone: z.string().trim().max(40).optional(),
  source: z.string().trim().max(80).optional(),
  resumeFileKey: z.string().trim().max(300).optional(),
  deleteAfter: dateStr.optional(),
});
export const createApplicationSchema = z.strictObject({
  openingId: uuid,
  candidateId: uuid,
});
export const createTrainingCourseSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  category: z.string().trim().max(80).optional(),
  validityMonths: z.number().int().positive().nullable().optional(),
  isMandatory: z.boolean().default(false),
});
export const createTrainingRecordSchema = z.strictObject({
  employeeId: uuid,
  courseId: uuid,
  completedOn: dateStr,
  expiresOn: dateStr.nullable().optional(),
  certificateFileKey: z.string().trim().max(300).optional(),
  trainer: z.string().trim().max(120).optional(),
  score: z.number().min(0).max(100).optional(),
});
export const createHrCaseSchema = z.strictObject({
  employeeId: uuid,
  caseType: z.enum(['disciplinary', 'grievance', 'investigation']),
  summary: z.string().trim().min(1).max(1000),
});
export const createEmployeeAssetSchema = z.strictObject({
  employeeId: uuid,
  item: z.string().trim().min(1).max(160),
  identifier: z.string().trim().max(120).optional(),
  issuedOn: dateStr,
});

// Domain 48
export const createAnnouncementSchema = z.strictObject({
  hotelId: uuid.nullable().optional(),
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(4000),
  audience: z.record(z.string(), z.unknown()),
  requiresAck: z.boolean().default(false),
  expiresAt: z.string().datetime().optional(),
});
export const createTaskSchema = z.strictObject({
  hotelId: uuid.nullable().optional(),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional(),
  assigneeId: uuid.nullable().optional(),
  dueAt: z.string().datetime().optional(),
  recurrenceRule: z.string().trim().max(120).optional(),
});
export const createSopSchema = z.strictObject({
  hotelId: uuid.nullable().optional(),
  title: z.string().trim().min(1).max(200),
  category: z.string().trim().max(80).optional(),
});
export const publishSopVersionSchema = z.strictObject({
  body: z.string().trim().min(1),
  changeNote: z.string().trim().max(500).optional(),
  requiresReack: z.boolean().default(false),
});

// Domain 49
export const createDocumentTemplateSchema = z.strictObject({
  hotelId: uuid.nullable().optional(),
  docType: z.string().trim().min(1).max(80),
  language: z.string().trim().length(2).default('en'),
  format: z.enum(['pdf_a4', 'pdf_a5', 'thermal_80', 'thermal_58', 'label']),
  content: z.string().trim().min(1),
  css: z.string().optional(),
  version: z.number().int().positive().default(1),
});
export const createPrinterSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  printerType: z.enum(['a4', 'thermal', 'label']),
  location: z.string().trim().max(160).optional(),
  agentId: uuid.nullable().optional(),
});
export const createPrintJobSchema = z.strictObject({
  printerId: uuid,
  docType: z.string().trim().min(1).max(80),
  refType: z.string().trim().max(80).optional(),
  refId: z.string().trim().max(120).optional(),
  copies: z.number().int().min(1).max(20).default(1),
});

// Domain 50
export const createTerminalSchema = z.strictObject({
  outletId: uuid.nullable().optional(),
  provider: z.string().trim().min(1).max(80),
  serialNo: z.string().trim().min(1).max(120),
  label: z.string().trim().max(120).optional(),
});
export const importSettlementSchema = z.strictObject({
  provider: z.string().trim().min(1).max(80),
  providerBatchId: z.string().trim().min(1).max(120),
  settledOn: dateStr,
  gross: money,
  fees: money.default(0),
  net: money,
  lines: z.array(z.strictObject({
    providerTxnRef: z.string().trim().min(1).max(160),
    amount: money,
    fee: money.default(0),
  })).min(1),
});
export const createChargebackSchema = z.strictObject({
  paymentId: uuid,
  reasonCode: z.string().trim().max(80).optional(),
  amount: money.positive(),
  respondBy: dateStr.optional(),
});

// Domain 51
export const declareDowntimeSchema = z.strictObject({
  scope: z.enum(['system', 'internet', 'payments', 'channel', 'power']),
  startedAt: z.string().datetime(),
  notes: z.string().trim().max(1000).optional(),
});
export const createLateEntrySchema = z.strictObject({
  entryType: z.string().trim().min(1).max(80),
  occurredAt: z.string().datetime(),
  payload: z.record(z.string(), z.unknown()),
  paperRef: z.string().trim().max(120).optional(),
});
