import { parseOrThrow } from '../../common/validation.js';
import { loadUserPermissions } from '../../common/permissions.js';
import * as s from './operations-safety.schema.js';
import * as svc from './operations-safety.service.js';

export const listIncidents = async (req, res) => {
  let includeConfidential = Boolean(req.user.isSuperAdmin);
  if (!includeConfidential) {
    const perms = await loadUserPermissions(req.user.id);
    includeConfidential = perms.global.has('incident.read_confidential') || Boolean(perms.byHotel.get(req.params.hotelId)?.has('incident.read_confidential'));
  }
  res.json({ data: await svc.listIncidents(req.params.hotelId, includeConfidential) });
};
export const createIncident = async (req, res) => res.status(201).json({ data: await svc.createIncident(req.params.hotelId, parseOrThrow(s.createIncidentSchema, req.body), req.user.id) });
export const closeIncident = async (req, res) => res.json({ data: await svc.closeIncident(req.params.hotelId, req.params.id, req.user.id) });
export const listVisitorLogs = async (req, res) => res.json({ data: await svc.listVisitorLogs(req.params.hotelId) });
export const createVisitorLog = async (req, res) => res.status(201).json({ data: await svc.createVisitorLog(req.params.hotelId, parseOrThrow(s.createVisitorLogSchema, req.body), req.user.id) });
export const listPermits = async (req, res) => res.json({ data: await svc.listPermits(req.params.hotelId) });
export const createPermit = async (req, res) => res.status(201).json({ data: await svc.createPermit(req.params.hotelId, parseOrThrow(s.createPermitSchema, req.body), req.user.id) });
export const createEmergencyDrill = async (req, res) => res.status(201).json({ data: await svc.createEmergencyDrill(req.params.hotelId, parseOrThrow(s.createEmergencyDrillSchema, req.body), req.user.id) });

export const listTempPoints = async (req, res) => res.json({ data: await svc.listTempPoints(req.params.hotelId) });
export const createTempPoint = async (req, res) => res.status(201).json({ data: await svc.createTempPoint(req.params.hotelId, parseOrThrow(s.createTempPointSchema, req.body), req.user.id) });
export const logTemperature = async (req, res) => res.status(201).json({ data: await svc.logTemperature(req.params.hotelId, req.params.id, parseOrThrow(s.logTemperatureSchema, req.body), req.user.id) });
export const upsertAllergen = async (req, res) => res.status(201).json({ data: await svc.upsertAllergen(parseOrThrow(s.upsertAllergenSchema, req.body), req.user.id) });
export const createPestVisit = async (req, res) => res.status(201).json({ data: await svc.createPestVisit(req.params.hotelId, parseOrThrow(s.createPestVisitSchema, req.body), req.user.id) });

export const listChecklistTemplates = async (_req, res) => res.json({ data: await svc.listChecklistTemplates() });
export const createChecklistTemplate = async (req, res) => res.status(201).json({ data: await svc.createChecklistTemplate(parseOrThrow(s.createChecklistTemplateSchema, req.body), req.user.id) });
export const listAudits = async (req, res) => res.json({ data: await svc.listAudits(req.params.hotelId) });
export const createAudit = async (req, res) => res.status(201).json({ data: await svc.createAudit(req.params.hotelId, parseOrThrow(s.createAuditSchema, req.body), req.user.id) });
export const submitAuditResponse = async (req, res) => res.status(201).json({ data: await svc.submitAuditResponse(req.params.hotelId, req.params.id, parseOrThrow(s.submitAuditResponseSchema, req.body), req.user.id) });
export const submitAudit = async (req, res) => res.json({ data: await svc.submitAudit(req.params.hotelId, req.params.id, req.user.id) });

export const listVendorContracts = async (req, res) => res.json({ data: await svc.listVendorContracts(req.params.hotelId) });
export const createVendorContract = async (req, res) => res.status(201).json({ data: await svc.createVendorContract(req.params.hotelId, parseOrThrow(s.createVendorContractSchema, req.body), req.user.id) });
export const createVendorReview = async (req, res) => res.status(201).json({ data: await svc.createVendorReview(req.params.hotelId, parseOrThrow(s.createVendorReviewSchema, req.body), req.user.id) });

export const listProjects = async (req, res) => res.json({ data: await svc.listProjects(req.params.hotelId) });
export const createProject = async (req, res) => res.status(201).json({ data: await svc.createProject(req.params.hotelId, parseOrThrow(s.createProjectSchema, req.body), req.user.id) });
export const addProjectCost = async (req, res) => res.status(201).json({ data: await svc.addProjectCost(req.params.hotelId, req.params.id, parseOrThrow(s.createProjectCostSchema, req.body), req.user.id) });

export const listMeters = async (req, res) => res.json({ data: await svc.listMeters(req.params.hotelId) });
export const createMeter = async (req, res) => res.status(201).json({ data: await svc.createMeter(req.params.hotelId, parseOrThrow(s.createMeterSchema, req.body), req.user.id) });
export const recordMeterReading = async (req, res) => res.status(201).json({ data: await svc.recordMeterReading(req.params.hotelId, req.params.id, parseOrThrow(s.recordMeterReadingSchema, req.body), req.user.id) });
export const listIotDevices = async (req, res) => res.json({ data: await svc.listIotDevices(req.params.hotelId) });
export const createIotDevice = async (req, res) => res.status(201).json({ data: await svc.createIotDevice(req.params.hotelId, parseOrThrow(s.createIotDeviceSchema, req.body), req.user.id) });
export const recordDeviceEvent = async (req, res) => res.status(201).json({ data: await svc.recordDeviceEvent(req.params.hotelId, req.params.id, parseOrThrow(s.recordDeviceEventSchema, req.body)) });

export const listPrivacyRequests = async (_req, res) => res.json({ data: await svc.listPrivacyRequests() });
export const createPrivacyRequest = async (req, res) => res.status(201).json({ data: await svc.createPrivacyRequest(parseOrThrow(s.createPrivacyRequestSchema, req.body), req.user.id) });
export const completePrivacyRequest = async (req, res) => res.json({ data: await svc.completePrivacyRequest(req.params.id, req.body?.outcome, req.user.id) });
export const listRetentionPolicies = async (_req, res) => res.json({ data: await svc.listRetentionPolicies() });
export const upsertRetentionPolicy = async (req, res) => res.json({ data: await svc.upsertRetentionPolicy(parseOrThrow(s.upsertRetentionPolicySchema, req.body), req.user.id) });
export const listDataBreaches = async (_req, res) => res.json({ data: await svc.listDataBreaches() });
export const createDataBreach = async (req, res) => res.status(201).json({ data: await svc.createDataBreach(parseOrThrow(s.createDataBreachSchema, req.body), req.user.id) });

export const upsertUnitComponent = async (req, res) => res.json({ data: await svc.upsertUnitComponent(req.params.hotelId, parseOrThrow(s.upsertUnitComponentSchema, req.body), req.user.id) });
export const listLeases = async (req, res) => res.json({ data: await svc.listLeases(req.params.hotelId) });
export const createLease = async (req, res) => res.status(201).json({ data: await svc.createLease(req.params.hotelId, parseOrThrow(s.createLeaseSchema, req.body), req.user.id) });
export const createRecurringCharge = async (req, res) => res.status(201).json({ data: await svc.createRecurringCharge(req.params.hotelId, parseOrThrow(s.createRecurringChargeSchema, req.body), req.user.id) });
