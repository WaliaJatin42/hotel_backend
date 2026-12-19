import { parseOrThrow } from '../../common/validation.js';
import { createImportSchema, entityTypeParamSchema, idParamSchema } from './imports.schema.js';
import * as svc from './imports.service.js';

export async function getTemplateHandler(req, res) {
  const { entityType } = parseOrThrow(entityTypeParamSchema, req.params);
  res.json({ data: svc.getImportTemplate(entityType) });
}
export async function createImportHandler(req, res) {
  const body = parseOrThrow(createImportSchema, req.body);
  res.status(201).json({ data: await svc.createAndValidateImportJob(body, req.user) });
}
export async function getImportHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  res.json({ data: await svc.getImportJob(id) });
}
export async function getImportErrorsHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  res.json({ data: await svc.getImportJobErrors(id) });
}
export async function commitImportHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  res.json({ data: await svc.commitImportJob(id, req.user) });
}
export async function rollbackImportHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  res.json({ data: await svc.rollbackImportJob(id, req.user) });
}
