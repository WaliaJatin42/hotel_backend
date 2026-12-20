import { parseOrThrow } from '../../common/validation.js';
import * as s from './platform.schema.js';
import * as svc from './platform.service.js';

export const listTenants = async (_req, res) => res.json({ data: await svc.listTenants() });
export const createTenant = async (req, res) => res.status(201).json({ data: await svc.createTenant(parseOrThrow(s.createTenantSchema, req.body), req.user.id) });
export const listPlans = async (_req, res) => res.json({ data: await svc.listPlans() });
export const createPlan = async (req, res) => res.status(201).json({ data: await svc.createPlan(parseOrThrow(s.createPlanSchema, req.body), req.user.id) });

export const listMyDevices = async (req, res) => res.json({ data: await svc.listDevices(req.user.id) });
export const registerMyDevice = async (req, res) => res.status(201).json({ data: await svc.registerDevice(parseOrThrow(s.registerDeviceSchema, req.body), req.user.id) });
export const revokeDevice = async (req, res) => res.json({ data: await svc.revokeDevice(req.params.id, req.user.id) });
export const getChangesSince = async (req, res) => res.json({ data: await svc.getChangesSince(req.params.hotelId, req.query.since, req.query.limit) });
export const recordClientAction = async (req, res) => res.json({ data: await svc.recordClientAction(parseOrThrow(s.syncClientActionSchema, req.body), req.user.id) });

export const listLanguages = async (_req, res) => res.json({ data: await svc.listLanguages() });
export const upsertTranslation = async (req, res) => res.json({ data: await svc.upsertTranslation(parseOrThrow(s.upsertTranslationSchema, req.body), req.user.id) });
export const listCurrencies = async (_req, res) => res.json({ data: await svc.listCurrencies() });
export const upsertCurrency = async (req, res) => res.json({ data: await svc.upsertCurrency(parseOrThrow(s.upsertCurrencySchema, req.body), req.user.id) });

export const createFileMetadata = async (req, res) => res.status(201).json({ data: await svc.createFileMetadata(parseOrThrow(s.createFileMetadataSchema, req.body), req.user.id) });
export const markFileReady = async (req, res) => res.json({ data: await svc.markFileReady(req.params.id, req.user.id) });
export const softDeleteFile = async (req, res) => res.json({ data: await svc.softDeleteFile(req.params.id, req.user.id) });

export const upsertSearchDocument = async (req, res) => res.json({ data: await svc.upsertSearchDocument(parseOrThrow(s.upsertSearchDocSchema, req.body)) });
export const searchDocuments = async (req, res) => res.json({ data: await svc.searchDocuments(req.query.q, req.user, req.query.hotelId || null) });

export const listJobRuns = async (req, res) => res.json({ data: await svc.listJobRuns(req.query.jobName) });
export const listSystemAlerts = async (_req, res) => res.json({ data: await svc.listSystemAlerts() });
export const acknowledgeSystemAlert = async (req, res) => res.json({ data: await svc.acknowledgeSystemAlert(req.params.id, req.user.id) });

export const listApiClients = async (_req, res) => res.json({ data: await svc.listApiClients() });
export const createApiClient = async (req, res) => res.status(201).json({ data: await svc.createApiClient(parseOrThrow(s.createApiClientSchema, req.body), req.user.id) });
export const revokeApiClient = async (req, res) => res.json({ data: await svc.revokeApiClient(req.params.id, req.user.id) });

export const listAiAuditLogs = async (_req, res) => res.json({ data: await svc.listAiAuditLogs() });
export const createAiAuditLog = async (req, res) => res.status(201).json({ data: await svc.createAiAuditLog(parseOrThrow(s.createAiAuditLogSchema, req.body), req.user.id) });
export const listWarehouseSyncState = async (_req, res) => res.json({ data: await svc.listWarehouseSyncState() });

export const listAccessReviews = async (_req, res) => res.json({ data: await svc.listAccessReviews() });
export const createAccessReview = async (req, res) => res.status(201).json({ data: await svc.createAccessReview(parseOrThrow(s.createAccessReviewSchema, req.body), req.user.id) });
export const decideAccessReviewItem = async (req, res) => res.json({ data: await svc.decideAccessReviewItem(req.params.id, req.params.userId, parseOrThrow(s.decideAccessReviewItemSchema, req.body).decision, req.user.id) });
export const listSubprocessors = async (_req, res) => res.json({ data: await svc.listSubprocessors() });
export const createSubprocessor = async (req, res) => res.status(201).json({ data: await svc.createSubprocessor(parseOrThrow(s.createSubprocessorSchema, req.body), req.user.id) });
