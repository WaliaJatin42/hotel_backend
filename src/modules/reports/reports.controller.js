import { parseOrThrow } from '../../common/validation.js';
import {
  createSavedReportSchema,
  dashboardQuerySchema,
  dateRangeParamsSchema,
  groupRunSchema,
  hotelIdParamSchema,
  hotelReportParamSchema,
  idParamSchema,
  listExchangeRatesQuerySchema,
  rebuildStatsSchema,
  reportKeyParamSchema,
  updateSavedReportSchema,
  upsertExchangeRateSchema,
} from './reports.schema.js';
import * as svc from './reports.service.js';

export async function listReportsHandler(req, res) {
  res.json({ data: await svc.listAvailableReports(req.user) });
}
export async function runReportHandler(req, res) {
  const { hotelId, key } = parseOrThrow(hotelReportParamSchema, req.params);
  const params = parseOrThrow(dateRangeParamsSchema, req.body);
  res.json({ data: await svc.runReport(hotelId, key, params, req.user) });
}
export async function runGroupReportHandler(req, res) {
  const { key } = parseOrThrow(reportKeyParamSchema, req.params);
  const params = parseOrThrow(groupRunSchema, req.body);
  res.json({ data: await svc.runGroupComparison(key, params, req.user) });
}
export async function getDashboardHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const { date } = parseOrThrow(dashboardQuerySchema, req.query);
  res.json({ data: await svc.getDashboard(hotelId, date) });
}
export async function exportReportHandler(req, res) {
  const { hotelId, key } = parseOrThrow(hotelReportParamSchema, req.params);
  const params = parseOrThrow(dateRangeParamsSchema, req.body);
  res.status(201).json({ data: await svc.exportReport(hotelId, key, params, req.user) });
}
export async function getReportRunHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  res.json({ data: await svc.getReportRun(id, req.user) });
}
export async function rebuildStatsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(rebuildStatsSchema, req.body);
  res.json({ data: await svc.rebuildStatsRange(hotelId, body.from, body.to, req.user) });
}
export async function listExchangeRatesHandler(req, res) {
  const q = parseOrThrow(listExchangeRatesQuerySchema, req.query);
  res.json({ data: await svc.listExchangeRates(q) });
}
export async function upsertExchangeRateHandler(req, res) {
  const body = parseOrThrow(upsertExchangeRateSchema, req.body);
  res.json({ data: await svc.upsertExchangeRate(body, req.user) });
}
export async function listSavedReportsHandler(req, res) {
  res.json({ data: await svc.listSavedReports(req.user) });
}
export async function createSavedReportHandler(req, res) {
  const body = parseOrThrow(createSavedReportSchema, req.body);
  res.status(201).json({ data: await svc.createSavedReport(body, req.user) });
}
export async function updateSavedReportHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(updateSavedReportSchema, req.body);
  res.json({ data: await svc.updateSavedReport(id, body, req.user) });
}
export async function deleteSavedReportHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  await svc.deleteSavedReport(id, req.user);
  res.status(204).send();
}
