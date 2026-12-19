import { parseOrThrow } from '../../common/validation.js';
import {
  createCompanySchema,
  idParamSchema,
  listCompaniesQuerySchema,
  updateCompanySchema,
} from './companies.schema.js';
import {
  createCompany,
  deleteCompany,
  listCompanies,
  updateCompany,
} from './companies.service.js';

export async function listHandler(req, res) {
  const params = parseOrThrow(listCompaniesQuerySchema, req.query);
  return res.json({ data: await listCompanies(params) });
}

export async function createHandler(req, res) {
  const body = parseOrThrow(createCompanySchema, req.body);
  return res.status(201).json({ data: await createCompany(body, req.user) });
}

export async function updateHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(updateCompanySchema, req.body);
  return res.json({ data: await updateCompany(id, body, req.user) });
}

export async function deleteHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  await deleteCompany(id, req.user);
  return res.status(204).send();
}
