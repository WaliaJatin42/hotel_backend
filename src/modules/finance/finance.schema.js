import { z } from 'zod';
import { UUID_REGEX, isValidCurrencyCode, isValidDate } from '../../common/validation.js';

const uuid = z.string().regex(UUID_REGEX, 'Invalid UUID');
const dateStr = z.string().refine(isValidDate, 'Invalid date (YYYY-MM-DD)');
const currency = z.string().toUpperCase().refine(isValidCurrencyCode, 'Invalid currency code');
const money = z.number().finite();

// Domain 20: Finance & Accounting
export const createGlAccountSchema = z.strictObject({
  code: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(160),
  accountType: z.enum(['asset', 'liability', 'equity', 'revenue', 'expense']),
  parentId: uuid.nullable().optional(),
  isPostable: z.boolean().optional(),
});

export const updateGlAccountSchema = z.strictObject({
  name: z.string().trim().min(1).max(160).optional(),
  parentId: uuid.nullable().optional(),
  isPostable: z.boolean().optional(),
  isActive: z.boolean().optional(),
});

export const createFiscalPeriodSchema = z.strictObject({
  legalEntityId: uuid.nullable().optional(),
  periodStart: dateStr,
  periodEnd: dateStr,
}).refine((v) => v.periodEnd >= v.periodStart, 'periodEnd must be on or after periodStart');

export const journalLineSchema = z.strictObject({
  accountId: uuid,
  hotelId: uuid.nullable().optional(),
  department: z.string().trim().max(80).nullable().optional(),
  debit: money.min(0).default(0),
  credit: money.min(0).default(0),
}).refine((l) => (l.debit === 0) !== (l.credit === 0), 'Each line must have either debit or credit > 0');

export const createJournalEntrySchema = z.strictObject({
  hotelId: uuid.nullable().optional(),
  entryDate: dateStr,
  description: z.string().trim().max(500).optional(),
  source: z.enum(['manual', 'night_audit', 'ap', 'ar', 'depreciation', 'intercompany']).optional(),
  sourceRef: z.string().trim().max(120).nullable().optional(),
  lines: z.array(journalLineSchema).min(2),
});

export const createApBillSchema = z.strictObject({
  vendorId: uuid,
  billNo: z.string().trim().min(1).max(80),
  billDate: dateStr,
  dueDate: dateStr,
  poId: uuid.nullable().optional(),
  grnId: uuid.nullable().optional(),
  currencyCode: currency,
  subtotal: money.nonnegative(),
  taxTotal: money.nonnegative().default(0),
  total: money.positive(),
});

export const createApPaymentSchema = z.strictObject({
  vendorId: uuid,
  paidOn: dateStr,
  method: z.string().trim().min(1).max(40),
  amount: money.positive(),
  bankAccountId: uuid.nullable().optional(),
  reference: z.string().trim().max(120).optional(),
  allocations: z.array(z.strictObject({ billId: uuid, amount: money.positive() })).optional(),
});

export const createArReceiptSchema = z.strictObject({
  companyId: uuid,
  receivedOn: dateStr,
  method: z.string().trim().min(1).max(40),
  amount: money.positive(),
  bankAccountId: uuid.nullable().optional(),
  reference: z.string().trim().max(120).optional(),
  allocations: z.array(z.strictObject({ invoiceId: uuid, amount: money.positive() })).optional(),
});

export const createBankAccountSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  bankName: z.string().trim().max(120).optional(),
  accountLast4: z.string().trim().max(4).optional(),
  currencyCode: currency,
  glAccountId: uuid.nullable().optional(),
});

export const importBankLinesSchema = z.strictObject({
  lines: z.array(z.strictObject({
    txnDate: dateStr,
    description: z.string().trim().max(300).optional(),
    reference: z.string().trim().max(120).optional(),
    amount: money,
    importHash: z.string().trim().min(1).max(128).optional(),
  })).min(1),
});

export const matchBankLineSchema = z.strictObject({
  matchType: z.enum(['payment', 'ar_receipt', 'ap_payment', 'journal', 'fee']),
  matchId: z.string().trim().min(1).max(120),
  amount: money,
});

export const upsertBudgetSchema = z.strictObject({
  fiscalYear: z.number().int().min(2000).max(2100),
  accountId: uuid,
  month: z.number().int().min(1).max(12),
  amount: money,
});

export const createFixedAssetSchema = z.strictObject({
  assetId: uuid.nullable().optional(),
  name: z.string().trim().min(1).max(160),
  cost: money.positive(),
  inServiceDate: dateStr,
  method: z.enum(['straight_line', 'declining_balance']).default('straight_line'),
  usefulLifeMonths: z.number().int().positive(),
  salvageValue: money.nonnegative().default(0),
});

export const runDepreciationSchema = z.strictObject({
  periodEnd: dateStr,
});

// Domain 21: Legal Entities
export const createLegalEntitySchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  taxRegistrationNo: z.string().trim().max(80).optional(),
  countryCode: z.string().trim().length(2).toUpperCase(),
  baseCurrency: currency,
  fiscalYearStartMonth: z.number().int().min(1).max(12).default(4),
  address: z.string().trim().max(500).optional(),
});

export const updateLegalEntitySchema = createLegalEntitySchema.partial().extend({
  isActive: z.boolean().optional(),
});

export const linkHotelEntitySchema = z.strictObject({
  legalEntityId: uuid.nullable(),
});

export const createIntercompanySchema = z.strictObject({
  fromEntityId: uuid,
  toEntityId: uuid,
  description: z.string().trim().min(1).max(400),
  amount: money.positive(),
  currencyCode: currency,
  txnDate: dateStr,
}).refine((v) => v.fromEntityId !== v.toEntityId, 'Entities must differ');

// Domain 22: Tax Jurisdictions
export const createTaxJurisdictionSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  authority: z.string().trim().max(160).optional(),
  countryCode: z.string().trim().length(2).toUpperCase().optional(),
  region: z.string().trim().max(120).optional(),
  city: z.string().trim().max(120).optional(),
});

export const createTaxExemptionSchema = z.strictObject({
  guestId: uuid.nullable().optional(),
  companyId: uuid.nullable().optional(),
  exemptionType: z.string().trim().min(1).max(80),
  certificateNo: z.string().trim().max(80).optional(),
  validFrom: dateStr.optional(),
  validTo: dateStr.optional(),
  jurisdictionId: uuid.nullable().optional(),
  fileKey: z.string().trim().max(300).optional(),
});

// Domain 23: Owners
export const createOwnerSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  email: z.string().trim().email().optional(),
  taxRegistrationNo: z.string().trim().max(80).optional(),
  userId: uuid.nullable().optional(),
});

export const linkHotelOwnerSchema = z.strictObject({
  ownerId: uuid,
  sharePercent: z.number().positive().max(100),
});

export const createManagementContractSchema = z.strictObject({
  validFrom: dateStr,
  validTo: dateStr.nullable().optional(),
  feeRules: z.record(z.string(), z.unknown()),
  reservePercent: z.number().min(0).max(100).default(0),
});

export const generateOwnerStatementSchema = z.strictObject({
  period: z.string().regex(/^\d{4}-\d{2}$/, 'Period must be YYYY-MM'),
  expenses: money.nonnegative().default(0),
});

// Domain 24: Cashiering
export const openCashierShiftSchema = z.strictObject({
  station: z.string().trim().min(1).max(80),
  openingFloat: money.nonnegative().default(0),
});

export const closeCashierShiftSchema = z.strictObject({
  countedCash: money.nonnegative(),
  countedByMethod: z.record(z.string(), money).optional(),
});

export const createCashMovementSchema = z.strictObject({
  movementType: z.enum(['safe_drop', 'pickup', 'petty_cash', 'float_add', 'expense']),
  amount: money.positive(),
  reason: z.string().trim().min(1).max(300),
  receiptFileKey: z.string().trim().max(300).optional(),
});

// Domain 25: Stored Value
export const issueStoredValueSchema = z.strictObject({
  kind: z.enum(['gift_card', 'voucher', 'credit_note', 'advance_deposit']),
  currencyCode: currency,
  amount: money.positive(),
  expiresAt: dateStr.nullable().optional(),
  guestId: uuid.nullable().optional(),
  reservationId: uuid.nullable().optional(),
  code: z.string().trim().min(6).max(64).optional(),
});

export const storedValueTxnSchema = z.strictObject({
  amount: money.positive(),
  refType: z.string().trim().max(80).optional(),
  refId: z.string().trim().max(120).optional(),
});
