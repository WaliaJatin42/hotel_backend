import { parseOrThrow } from '../../common/validation.js';
import * as s from './workplace.schema.js';
import * as svc from './workplace.service.js';

export const listJobOpenings = async (req, res) => res.json({ data: await svc.listJobOpenings(req.params.hotelId) });
export const createJobOpening = async (req, res) => res.status(201).json({ data: await svc.createJobOpening(req.params.hotelId, parseOrThrow(s.createJobOpeningSchema, req.body), req.user.id) });
export const listCandidates = async (_req, res) => res.json({ data: await svc.listCandidates() });
export const createCandidate = async (req, res) => res.status(201).json({ data: await svc.createCandidate(parseOrThrow(s.createCandidateSchema, req.body), req.user.id) });
export const createApplication = async (req, res) => res.status(201).json({ data: await svc.createApplication(parseOrThrow(s.createApplicationSchema, req.body), req.user.id) });
export const listTrainingCourses = async (_req, res) => res.json({ data: await svc.listTrainingCourses() });
export const createTrainingCourse = async (req, res) => res.status(201).json({ data: await svc.createTrainingCourse(parseOrThrow(s.createTrainingCourseSchema, req.body), req.user.id) });
export const createTrainingRecord = async (req, res) => res.status(201).json({ data: await svc.createTrainingRecord(parseOrThrow(s.createTrainingRecordSchema, req.body), req.user.id) });
export const createHrCase = async (req, res) => res.status(201).json({ data: await svc.createHrCase(parseOrThrow(s.createHrCaseSchema, req.body), req.user.id) });
export const createEmployeeAsset = async (req, res) => res.status(201).json({ data: await svc.createEmployeeAsset(parseOrThrow(s.createEmployeeAssetSchema, req.body), req.user.id) });

export const listAnnouncements = async (req, res) => res.json({ data: await svc.listAnnouncements(req.query.hotelId || null) });
export const createAnnouncement = async (req, res) => res.status(201).json({ data: await svc.createAnnouncement(parseOrThrow(s.createAnnouncementSchema, req.body), req.user.id) });
export const acknowledgeAnnouncement = async (req, res) => res.json({ data: await svc.acknowledgeAnnouncement(req.params.id, req.user.id) });
export const listTasks = async (req, res) => res.json({ data: await svc.listTasks(req.query.hotelId || null) });
export const createTask = async (req, res) => res.status(201).json({ data: await svc.createTask(parseOrThrow(s.createTaskSchema, req.body), req.user.id) });
export const completeTask = async (req, res) => res.json({ data: await svc.completeTask(req.params.id, req.user.id) });
export const listSops = async (_req, res) => res.json({ data: await svc.listSops() });
export const createSop = async (req, res) => res.status(201).json({ data: await svc.createSop(parseOrThrow(s.createSopSchema, req.body), req.user.id) });
export const publishSopVersion = async (req, res) => res.status(201).json({ data: await svc.publishSopVersion(req.params.id, parseOrThrow(s.publishSopVersionSchema, req.body), req.user.id) });
export const acknowledgeSop = async (req, res) => res.json({ data: await svc.acknowledgeSop(req.params.id, req.params.version, req.user.id) });

export const listDocumentTemplates = async (req, res) => res.json({ data: await svc.listDocumentTemplates(req.query.docType) });
export const createDocumentTemplate = async (req, res) => res.status(201).json({ data: await svc.createDocumentTemplate(parseOrThrow(s.createDocumentTemplateSchema, req.body), req.user.id) });
export const listPrinters = async (req, res) => res.json({ data: await svc.listPrinters(req.params.hotelId) });
export const createPrinter = async (req, res) => res.status(201).json({ data: await svc.createPrinter(req.params.hotelId, parseOrThrow(s.createPrinterSchema, req.body), req.user.id) });
export const createPrintJob = async (req, res) => res.status(201).json({ data: await svc.createPrintJob(req.params.hotelId, parseOrThrow(s.createPrintJobSchema, req.body), req.user.id) });

export const listTerminals = async (req, res) => res.json({ data: await svc.listTerminals(req.params.hotelId) });
export const createTerminal = async (req, res) => res.status(201).json({ data: await svc.createTerminal(req.params.hotelId, parseOrThrow(s.createTerminalSchema, req.body), req.user.id) });
export const importSettlementBatch = async (req, res) => res.status(201).json({ data: await svc.importSettlementBatch(req.params.hotelId, parseOrThrow(s.importSettlementSchema, req.body), req.user.id) });
export const listChargebacks = async (req, res) => res.json({ data: await svc.listChargebacks(req.params.hotelId) });
export const createChargeback = async (req, res) => res.status(201).json({ data: await svc.createChargeback(req.params.hotelId, parseOrThrow(s.createChargebackSchema, req.body), req.user.id) });

export const listDowntimeEvents = async (req, res) => res.json({ data: await svc.listDowntimeEvents(req.params.hotelId) });
export const declareDowntime = async (req, res) => res.status(201).json({ data: await svc.declareDowntime(req.params.hotelId, parseOrThrow(s.declareDowntimeSchema, req.body), req.user.id) });
export const createLateEntry = async (req, res) => res.status(201).json({ data: await svc.createLateEntry(req.params.hotelId, req.params.id, parseOrThrow(s.createLateEntrySchema, req.body), req.user.id) });
export const reconcileDowntime = async (req, res) => res.json({ data: await svc.reconcileDowntime(req.params.hotelId, req.params.id, req.user.id) });

export const getSandboxStatus = async (_req, res) => res.json({ data: svc.getSandboxStatus() });
