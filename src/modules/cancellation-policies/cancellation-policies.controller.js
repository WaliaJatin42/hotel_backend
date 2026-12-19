import { parseOrThrow } from '../../common/validation.js';
import {
  createPolicySchema,
  hotelIdParamSchema,
  policyIdParamSchema,
  updatePolicySchema,
} from './cancellation-policies.schema.js';
import {
  createPolicy,
  deletePolicy,
  listPolicies,
  updatePolicy,
} from './cancellation-policies.service.js';

export async function listHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const data = await listPolicies(hotelId);
  return res.json({ data });
}

export async function createHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createPolicySchema, req.body);
  const data = await createPolicy(hotelId, body, req.user);
  return res.status(201).json({ data });
}

export async function updateHandler(req, res) {
  const { hotelId, id } = parseOrThrow(policyIdParamSchema, req.params);
  const body = parseOrThrow(updatePolicySchema, req.body);
  const data = await updatePolicy(hotelId, id, body, req.user);
  return res.json({ data });
}

export async function deleteHandler(req, res) {
  const { hotelId, id } = parseOrThrow(policyIdParamSchema, req.params);
  await deletePolicy(hotelId, id, req.user);
  return res.status(204).send();
}
