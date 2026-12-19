import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import {
  createChargeCodeHandler,
  createFolioHandler,
  createPaymentHandler,
  creditNoteHandler,
  deleteChargeCodeHandler,
  getFolioHandler,
  getInvoiceHandler,
  getPaymentHandler,
  issueInvoiceHandler,
  listChargeCodesHandler,
  listFoliosHandler,
  nightAuditStatusHandler,
  paymentWebhookHandler,
  postAdjustmentHandler,
  postChargeHandler,
  refundPaymentHandler,
  runNightAuditHandler,
  transferFolioHandler,
  updateChargeCodeHandler,
  voidEntryHandler,
} from './billing.controller.js';

export const chargeCodesRouter = Router({ mergeParams: true });
chargeCodesRouter.use(authenticate);
chargeCodesRouter.get('/', requirePermission('charge_code.read'), listChargeCodesHandler);
chargeCodesRouter.post('/', requirePermission('charge_code.create'), createChargeCodeHandler);
chargeCodesRouter.patch('/:id', requirePermission('charge_code.edit'), updateChargeCodeHandler);
chargeCodesRouter.delete('/:id', requirePermission('charge_code.delete'), deleteChargeCodeHandler);

export const foliosRouter = Router({ mergeParams: true });
foliosRouter.use(authenticate);
foliosRouter.get('/', requirePermission('folio.read'), listFoliosHandler);
foliosRouter.get('/:id', requirePermission('folio.read'), getFolioHandler);
foliosRouter.post('/', requirePermission('folio.charge'), createFolioHandler);
foliosRouter.post('/:id/charges', requirePermission('folio.charge'), postChargeHandler);
foliosRouter.post('/:id/adjustments', requirePermission('folio.adjust'), postAdjustmentHandler);
foliosRouter.post('/:id/transfer', requirePermission('folio.transfer'), transferFolioHandler);
foliosRouter.post('/:id/invoice', requirePermission('invoice.create'), issueInvoiceHandler);

export const folioEntriesRouter = Router({ mergeParams: true });
folioEntriesRouter.use(authenticate);
folioEntriesRouter.post('/:id/void', requirePermission('folio.void'), voidEntryHandler);

export const paymentsRouter = Router({ mergeParams: true });
paymentsRouter.use(authenticate);
paymentsRouter.post('/', requirePermission('payment.create'), createPaymentHandler);
paymentsRouter.get('/:id', requirePermission('payment.read'), getPaymentHandler);
paymentsRouter.post('/:id/refund', requirePermission('payment.refund'), refundPaymentHandler);

export const invoicesRouter = Router({ mergeParams: true });
invoicesRouter.use(authenticate);
invoicesRouter.get('/:id', requirePermission('invoice.read'), getInvoiceHandler);
invoicesRouter.post('/:id/credit-note', requirePermission('invoice.credit_note'), creditNoteHandler);

export const nightAuditRouter = Router({ mergeParams: true });
nightAuditRouter.use(authenticate);
nightAuditRouter.get('/status', requirePermission('night_audit.read'), nightAuditStatusHandler);
nightAuditRouter.post('/run', requirePermission('night_audit.run'), runNightAuditHandler);

export const paymentWebhooksRouter = Router();
paymentWebhooksRouter.post('/:gateway', paymentWebhookHandler);
