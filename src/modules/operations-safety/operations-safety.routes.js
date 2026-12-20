import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import * as c from './operations-safety.controller.js';

export const opsGlobalRouter = Router();
opsGlobalRouter.use(authenticate);
opsGlobalRouter.put('/allergens', requirePermission('food_safety.manage_points'), c.upsertAllergen);
opsGlobalRouter.get('/checklist-templates', requirePermission('audit_template.read'), c.listChecklistTemplates);
opsGlobalRouter.post('/checklist-templates', requirePermission('audit_template.create'), c.createChecklistTemplate);
opsGlobalRouter.get('/privacy-requests', requirePermission('privacy_request.read'), c.listPrivacyRequests);
opsGlobalRouter.post('/privacy-requests', requirePermission('privacy_request.create'), c.createPrivacyRequest);
opsGlobalRouter.post('/privacy-requests/:id/complete', requirePermission('privacy_request.process'), c.completePrivacyRequest);
opsGlobalRouter.get('/retention-policies', requirePermission('retention_policy.read'), c.listRetentionPolicies);
opsGlobalRouter.put('/retention-policies', requirePermission('retention_policy.edit'), c.upsertRetentionPolicy);
opsGlobalRouter.get('/data-breaches', requirePermission('data_breach.read'), c.listDataBreaches);
opsGlobalRouter.post('/data-breaches', requirePermission('data_breach.create'), c.createDataBreach);

export const hotelOpsSafetyRouter = Router({ mergeParams: true });
hotelOpsSafetyRouter.use(authenticate);
hotelOpsSafetyRouter.get('/incidents', requirePermission('incident.read'), c.listIncidents);
hotelOpsSafetyRouter.post('/incidents', requirePermission('incident.create'), c.createIncident);
hotelOpsSafetyRouter.post('/incidents/:id/close', requirePermission('incident.close'), c.closeIncident);
hotelOpsSafetyRouter.get('/visitors', requirePermission('visitor.read'), c.listVisitorLogs);
hotelOpsSafetyRouter.post('/visitors', requirePermission('visitor.create'), c.createVisitorLog);
hotelOpsSafetyRouter.get('/permits', requirePermission('permit.read'), c.listPermits);
hotelOpsSafetyRouter.post('/permits', requirePermission('permit.create'), c.createPermit);
hotelOpsSafetyRouter.post('/emergency-drills', requirePermission('incident.create'), c.createEmergencyDrill);

hotelOpsSafetyRouter.get('/temperature-points', requirePermission('food_safety.read'), c.listTempPoints);
hotelOpsSafetyRouter.post('/temperature-points', requirePermission('food_safety.manage_points'), c.createTempPoint);
hotelOpsSafetyRouter.post('/temperature-points/:id/logs', requirePermission('food_safety.log'), c.logTemperature);
hotelOpsSafetyRouter.post('/pest-control-visits', requirePermission('food_safety.log'), c.createPestVisit);

hotelOpsSafetyRouter.get('/audits', requirePermission('audit.read'), c.listAudits);
hotelOpsSafetyRouter.post('/audits', requirePermission('audit.perform'), c.createAudit);
hotelOpsSafetyRouter.post('/audits/:id/responses', requirePermission('audit.perform'), c.submitAuditResponse);
hotelOpsSafetyRouter.post('/audits/:id/submit', requirePermission('audit.perform'), c.submitAudit);

hotelOpsSafetyRouter.get('/vendor-contracts', requirePermission('vendor_contract.read'), c.listVendorContracts);
hotelOpsSafetyRouter.post('/vendor-contracts', requirePermission('vendor_contract.create'), c.createVendorContract);
hotelOpsSafetyRouter.post('/vendor-reviews', requirePermission('vendor_review.create'), c.createVendorReview);

hotelOpsSafetyRouter.get('/projects', requirePermission('project.read'), c.listProjects);
hotelOpsSafetyRouter.post('/projects', requirePermission('project.create'), c.createProject);
hotelOpsSafetyRouter.post('/projects/:id/costs', requirePermission('project.edit'), c.addProjectCost);

hotelOpsSafetyRouter.get('/meters', requirePermission('utility.read'), c.listMeters);
hotelOpsSafetyRouter.post('/meters', requirePermission('utility.edit'), c.createMeter);
hotelOpsSafetyRouter.post('/meters/:id/readings', requirePermission('utility.record'), c.recordMeterReading);
hotelOpsSafetyRouter.get('/iot-devices', requirePermission('iot_device.read'), c.listIotDevices);
hotelOpsSafetyRouter.post('/iot-devices', requirePermission('iot_device.edit'), c.createIotDevice);
hotelOpsSafetyRouter.post('/iot-devices/:id/events', requirePermission('iot_device.control'), c.recordDeviceEvent);

hotelOpsSafetyRouter.put('/unit-components', requirePermission('room_type.edit'), c.upsertUnitComponent);
hotelOpsSafetyRouter.get('/leases', requirePermission('lease.read'), c.listLeases);
hotelOpsSafetyRouter.post('/leases', requirePermission('lease.create'), c.createLease);
hotelOpsSafetyRouter.post('/recurring-charges', requirePermission('recurring_charge.edit'), c.createRecurringCharge);
