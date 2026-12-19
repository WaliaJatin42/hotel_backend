import { parseOrThrow } from '../../common/validation.js';
import {
  createPolicySchema,
  decisionSchema,
  hotelIdParamSchema,
  idParamSchema,
  listHotelApprovalsQuerySchema,
  updatePolicySchema,
} from './approvals.schema.js';
import * as svc from './approvals.service.js';

export async function listPoliciesHandler(_req, res) { res.json({ data: await svc.listPolicies() }); }
export async function createPolicyHandler(req, res) { res.status(201).json({ data: await svc.createPolicy(parseOrThrow(createPolicySchema, req.body), req.user) }); }
export async function updatePolicyHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  res.json({ data: await svc.updatePolicy(id, parseOrThrow(updatePolicySchema, req.body), req.user) });
}
export async function deletePolicyHandler(req, res) {
  await svc.deletePolicy(parseOrThrow(idParamSchema, req.params).id, req.user);
  res.status(204).send();
}

export async function listInboxHandler(req, res) { res.json({ data: await svc.listInbox(req.user) }); }
export async function listMineHandler(req, res) { res.json({ data: await svc.listMyRequests(req.user) }); }
export async function listHotelApprovalsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  res.json({ data: await svc.listHotelApprovals(hotelId, parseOrThrow(listHotelApprovalsQuerySchema, req.query)) });
}
export async function getApprovalHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  res.json({ data: await svc.getApprovalById(id, req.user) });
}
export async function decideApprovalHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  res.json({ data: await svc.decideApproval(id, parseOrThrow(decisionSchema, req.body), req.user) });
}
export async function cancelApprovalHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  res.json({ data: await svc.cancelApproval(id, req.user) });
}
