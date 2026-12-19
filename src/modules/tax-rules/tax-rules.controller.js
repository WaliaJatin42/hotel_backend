import { parseOrThrow } from '../../common/validation.js';
import {
  createTaxRuleSchema,
  hotelIdParamSchema,
  listTaxRulesQuerySchema,
  taxRuleIdParamSchema,
  updateTaxRuleSchema,
} from './tax-rules.schema.js';
import {
  createTaxRule,
  deleteTaxRule,
  listTaxRules,
  updateTaxRule,
} from './tax-rules.service.js';

export async function listHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const filters = parseOrThrow(listTaxRulesQuerySchema, req.query);
  const data = await listTaxRules(hotelId, filters);
  return res.json({ data });
}

export async function createHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createTaxRuleSchema, req.body);
  const data = await createTaxRule(hotelId, body, req.user);
  return res.status(201).json({ data });
}

export async function updateHandler(req, res) {
  const { hotelId, id } = parseOrThrow(taxRuleIdParamSchema, req.params);
  const body = parseOrThrow(updateTaxRuleSchema, req.body);
  const data = await updateTaxRule(hotelId, id, body, req.user);
  return res.json({ data });
}

export async function deleteHandler(req, res) {
  const { hotelId, id } = parseOrThrow(taxRuleIdParamSchema, req.params);
  await deleteTaxRule(hotelId, id, req.user);
  return res.status(204).send();
}
