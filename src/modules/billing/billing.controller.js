import { parseOrThrow } from '../../common/validation.js';
import {
  createChargeCodeSchema,
  createFolioSchema,
  createPaymentSchema,
  createRefundSchema,
  creditNoteSchema,
  entryIdParamSchema,
  hotelIdParamSchema,
  idParamSchema,
  issueInvoiceSchema,
  listFoliosQuerySchema,
  postAdjustmentSchema,
  postChargeSchema,
  transferFolioSchema,
  updateChargeCodeSchema,
  voidEntrySchema,
  webhookParamSchema,
} from './billing.schema.js';
import {
  createChargeCode,
  createPayment,
  createRefund,
  deleteChargeCode,
  getFolioById,
  getInvoiceById,
  getNightAuditStatus,
  getPaymentById,
  issueCreditNote,
  issueInvoice,
  listChargeCodes,
  listFolios,
  openFolio,
  postAdjustment,
  postCharge,
  processPaymentWebhook,
  runNightAudit,
  transferBetweenFolios,
  updateChargeCode,
  voidFolioEntry,
} from './billing.service.js';

export async function listChargeCodesHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  return res.json({ data: await listChargeCodes(hotelId) });
}

export async function createChargeCodeHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createChargeCodeSchema, req.body);
  return res.status(201).json({ data: await createChargeCode(hotelId, body, req.user) });
}

export async function updateChargeCodeHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(updateChargeCodeSchema, req.body);
  return res.json({ data: await updateChargeCode(hotelId, id, body, req.user) });
}

export async function deleteChargeCodeHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  await deleteChargeCode(hotelId, id, req.user);
  return res.status(204).send();
}

export async function listFoliosHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const filters = parseOrThrow(listFoliosQuerySchema, req.query);
  return res.json({ data: await listFolios(hotelId, filters) });
}

export async function getFolioHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  return res.json({ data: await getFolioById(hotelId, id) });
}

export async function createFolioHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createFolioSchema, req.body);
  return res.status(201).json({ data: await openFolio(hotelId, body, req.user) });
}

export async function postChargeHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(postChargeSchema, req.body);
  return res.status(201).json({ data: await postCharge(hotelId, id, body, req.user) });
}

export async function postAdjustmentHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(postAdjustmentSchema, req.body);
  return res.status(201).json({ data: await postAdjustment(hotelId, id, body, req.user) });
}

export async function transferFolioHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(transferFolioSchema, req.body);
  return res.json({ data: await transferBetweenFolios(hotelId, id, body, req.user) });
}

export async function voidEntryHandler(req, res) {
  const { hotelId, id } = parseOrThrow(entryIdParamSchema, req.params);
  const body = parseOrThrow(voidEntrySchema, req.body);
  return res.json({ data: await voidFolioEntry(hotelId, id, body, req.user) });
}

export async function createPaymentHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createPaymentSchema, req.body);
  const rawIdem = req.headers['idempotency-key'];
  const idempotencyKey = typeof rawIdem === 'string' && rawIdem.trim().length > 0 ? rawIdem.trim() : null;
  const result = await createPayment(hotelId, body, req.user, idempotencyKey);
  return res.status(result.replayed ? 200 : 201).json({
    data: result.payment,
    checkout_url: result.checkoutUrl,
    replayed: result.replayed,
  });
}

export async function getPaymentHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  return res.json({ data: await getPaymentById(hotelId, id) });
}

export async function refundPaymentHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(createRefundSchema, req.body);
  return res.status(201).json({ data: await createRefund(hotelId, id, body, req.user) });
}

export async function paymentWebhookHandler(req, res) {
  const { gateway } = parseOrThrow(webhookParamSchema, req.params);
  const signature = req.headers['x-webhook-signature'];
  const rawBody = req.rawBody ?? JSON.stringify(req.body);
  const result = await processPaymentWebhook(gateway, rawBody, signature, req.body);
  return res.json({ ok: true, duplicate: result.duplicate });
}

export async function issueInvoiceHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(issueInvoiceSchema, req.body);
  return res.status(201).json({ data: await issueInvoice(hotelId, id, body, req.user) });
}

export async function creditNoteHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(creditNoteSchema, req.body);
  return res.status(201).json({ data: await issueCreditNote(hotelId, id, body, req.user) });
}

export async function getInvoiceHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  return res.json({ data: await getInvoiceById(hotelId, id) });
}

export async function nightAuditStatusHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  return res.json({ data: await getNightAuditStatus(hotelId) });
}

export async function runNightAuditHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  return res.status(201).json({ data: await runNightAudit(hotelId, req.user) });
}
