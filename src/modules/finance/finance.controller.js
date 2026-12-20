import { parseOrThrow } from '../../common/validation.js';
import * as s from './finance.schema.js';
import * as svc from './finance.service.js';

export const listGlAccounts = async (_req, res) => res.json({ data: await svc.listGlAccounts() });
export const createGlAccount = async (req, res) => res.status(201).json({ data: await svc.createGlAccount(parseOrThrow(s.createGlAccountSchema, req.body), req.user.id) });
export const updateGlAccount = async (req, res) => res.json({ data: await svc.updateGlAccount(req.params.id, parseOrThrow(s.updateGlAccountSchema, req.body), req.user.id) });

export const listFiscalPeriods = async (_req, res) => res.json({ data: await svc.listFiscalPeriods() });
export const createFiscalPeriod = async (req, res) => res.status(201).json({ data: await svc.createFiscalPeriod(parseOrThrow(s.createFiscalPeriodSchema, req.body), req.user.id) });
export const closeFiscalPeriod = async (req, res) => res.json({ data: await svc.setFiscalPeriodStatus(req.params.id, 'closed', req.user.id) });
export const reopenFiscalPeriod = async (req, res) => res.json({ data: await svc.setFiscalPeriodStatus(req.params.id, 'open', req.user.id) });

export const listJournalEntries = async (req, res) => res.json({ data: await svc.listJournalEntries(req.query.hotelId || null) });
export const getJournalEntry = async (req, res) => res.json({ data: await svc.getJournalEntry(req.params.id) });
export const createJournalEntry = async (req, res) => res.status(201).json({ data: await svc.createJournalEntry(parseOrThrow(s.createJournalEntrySchema, req.body), req.user.id) });
export const reverseJournalEntry = async (req, res) => res.status(201).json({ data: await svc.reverseJournalEntry(req.params.id, req.body?.entryDate, req.user.id) });

export const listApBills = async (req, res) => res.json({ data: await svc.listApBills(req.params.hotelId) });
export const createApBill = async (req, res) => res.status(201).json({ data: await svc.createApBill(req.params.hotelId, parseOrThrow(s.createApBillSchema, req.body), req.user.id) });
export const approveApBill = async (req, res) => res.json({ data: await svc.approveApBill(req.params.hotelId, req.params.id, req.user.id) });
export const createApPayment = async (req, res) => res.status(201).json({ data: await svc.createApPayment(req.params.hotelId, parseOrThrow(s.createApPaymentSchema, req.body), req.user.id) });
export const approveApPayment = async (req, res) => res.json({ data: await svc.approveApPayment(req.params.hotelId, req.params.id, req.user.id) });

export const listArReceipts = async (req, res) => res.json({ data: await svc.listArReceipts(req.params.hotelId) });
export const createArReceipt = async (req, res) => res.status(201).json({ data: await svc.createArReceipt(req.params.hotelId, parseOrThrow(s.createArReceiptSchema, req.body), req.user.id) });
export const getArAgeing = async (req, res) => res.json({ data: await svc.getArAgeing(req.params.hotelId) });

export const listBankAccounts = async (req, res) => res.json({ data: await svc.listBankAccounts(req.params.hotelId) });
export const createBankAccount = async (req, res) => res.status(201).json({ data: await svc.createBankAccount(req.params.hotelId, parseOrThrow(s.createBankAccountSchema, req.body), req.user.id) });
export const importBankLines = async (req, res) => res.status(201).json({ data: await svc.importBankStatementLines(req.params.hotelId, req.params.id, parseOrThrow(s.importBankLinesSchema, req.body).lines, req.user.id) });
export const matchBankLine = async (req, res) => res.status(201).json({ data: await svc.matchBankStatementLine(req.params.hotelId, req.params.id, parseOrThrow(s.matchBankLineSchema, req.body), req.user.id) });

export const listBudgets = async (req, res) => res.json({ data: await svc.listBudgets(req.params.hotelId, req.query.fiscalYear) });
export const upsertBudget = async (req, res) => res.json({ data: await svc.upsertBudget(req.params.hotelId, parseOrThrow(s.upsertBudgetSchema, req.body), req.user.id) });

export const listFixedAssets = async (req, res) => res.json({ data: await svc.listFixedAssets(req.params.hotelId) });
export const createFixedAsset = async (req, res) => res.status(201).json({ data: await svc.createFixedAsset(req.params.hotelId, parseOrThrow(s.createFixedAssetSchema, req.body), req.user.id) });
export const runDepreciation = async (req, res) => res.json({ data: await svc.runDepreciation(req.params.hotelId, parseOrThrow(s.runDepreciationSchema, req.body).periodEnd, req.user.id) });

export const listLegalEntities = async (_req, res) => res.json({ data: await svc.listLegalEntities() });
export const createLegalEntity = async (req, res) => res.status(201).json({ data: await svc.createLegalEntity(parseOrThrow(s.createLegalEntitySchema, req.body), req.user.id) });
export const updateLegalEntity = async (req, res) => res.json({ data: await svc.updateLegalEntity(req.params.id, parseOrThrow(s.updateLegalEntitySchema, req.body), req.user.id) });
export const linkHotelLegalEntity = async (req, res) => res.json({ data: await svc.linkHotelLegalEntity(req.params.hotelId, parseOrThrow(s.linkHotelEntitySchema, req.body).legalEntityId, req.user.id) });
export const listIntercompany = async (_req, res) => res.json({ data: await svc.listIntercompany() });
export const createIntercompany = async (req, res) => res.status(201).json({ data: await svc.createIntercompany(parseOrThrow(s.createIntercompanySchema, req.body), req.user.id) });
export const confirmIntercompany = async (req, res) => res.json({ data: await svc.updateIntercompanyStatus(req.params.id, 'confirmed', req.user.id) });

export const listTaxJurisdictions = async (_req, res) => res.json({ data: await svc.listTaxJurisdictions() });
export const createTaxJurisdiction = async (req, res) => res.status(201).json({ data: await svc.createTaxJurisdiction(parseOrThrow(s.createTaxJurisdictionSchema, req.body), req.user.id) });
export const listTaxExemptions = async (req, res) => res.json({ data: await svc.listTaxExemptions(req.params.hotelId) });
export const createTaxExemption = async (req, res) => res.status(201).json({ data: await svc.createTaxExemption(req.params.hotelId, parseOrThrow(s.createTaxExemptionSchema, req.body), req.user.id) });
export const verifyTaxExemption = async (req, res) => res.json({ data: await svc.verifyTaxExemption(req.params.hotelId, req.params.id, req.user.id) });
export const revokeTaxExemption = async (req, res) => res.json({ data: await svc.revokeTaxExemption(req.params.hotelId, req.params.id, req.user.id) });

export const listOwners = async (_req, res) => res.json({ data: await svc.listOwners() });
export const createOwner = async (req, res) => res.status(201).json({ data: await svc.createOwner(parseOrThrow(s.createOwnerSchema, req.body), req.user.id) });
export const linkHotelOwner = async (req, res) => res.json({ data: await svc.linkHotelOwner(req.params.hotelId, parseOrThrow(s.linkHotelOwnerSchema, req.body), req.user.id) });
export const createManagementContract = async (req, res) => res.status(201).json({ data: await svc.createManagementContract(req.params.hotelId, parseOrThrow(s.createManagementContractSchema, req.body), req.user.id) });
export const listOwnerStatements = async (req, res) => res.json({ data: await svc.listOwnerStatements(req.params.hotelId) });
export const generateOwnerStatement = async (req, res) => res.status(201).json({ data: await svc.generateOwnerStatement(req.params.hotelId, parseOrThrow(s.generateOwnerStatementSchema, req.body), req.user.id) });
export const approveOwnerStatement = async (req, res) => res.json({ data: await svc.setOwnerStatementStatus(req.params.hotelId, req.params.id, 'approved', req.user.id) });
export const publishOwnerStatement = async (req, res) => res.json({ data: await svc.setOwnerStatementStatus(req.params.hotelId, req.params.id, 'published', req.user.id) });

export const listCashierShifts = async (req, res) => res.json({ data: await svc.listCashierShifts(req.params.hotelId) });
export const openCashierShift = async (req, res) => res.status(201).json({ data: await svc.openCashierShift(req.params.hotelId, parseOrThrow(s.openCashierShiftSchema, req.body), req.user.id) });
export const closeCashierShift = async (req, res) => res.json({ data: await svc.closeCashierShift(req.params.hotelId, req.params.id, parseOrThrow(s.closeCashierShiftSchema, req.body), req.user.id) });
export const approveCashierShiftVariance = async (req, res) => res.json({ data: await svc.approveCashierShiftVariance(req.params.hotelId, req.params.id, req.user.id) });
export const createCashMovement = async (req, res) => res.status(201).json({ data: await svc.createCashMovement(req.params.hotelId, req.params.id, parseOrThrow(s.createCashMovementSchema, req.body), req.user.id) });

export const listStoredValue = async (req, res) => res.json({ data: await svc.listStoredValueAccounts(req.params.hotelId) });
export const issueStoredValue = async (req, res) => res.status(201).json({ data: await svc.issueStoredValue(req.params.hotelId, parseOrThrow(s.issueStoredValueSchema, req.body), req.user.id) });
export const redeemStoredValue = async (req, res) => res.json({ data: await svc.mutateStoredValue(req.params.hotelId, req.params.id, 'redeem', parseOrThrow(s.storedValueTxnSchema, req.body), req.user.id) });
export const refundStoredValue = async (req, res) => res.json({ data: await svc.mutateStoredValue(req.params.hotelId, req.params.id, 'refund', parseOrThrow(s.storedValueTxnSchema, req.body), req.user.id) });
export const adjustStoredValue = async (req, res) => res.json({ data: await svc.mutateStoredValue(req.params.hotelId, req.params.id, 'adjust', parseOrThrow(s.storedValueTxnSchema, req.body), req.user.id) });
export const voidStoredValue = async (req, res) => res.json({ data: await svc.voidStoredValue(req.params.hotelId, req.params.id, req.user.id) });
