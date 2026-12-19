import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import {
  addNoteHandler,
  createDocHandler,
  createHandler,
  deleteDocHandler,
  deleteHandler,
  getHandler,
  listDocsHandler,
  listHandler,
  listNotesHandler,
  mergeHandler,
  putConsentsHandler,
  revealDocHandler,
  staysHandler,
  updateHandler,
} from './guests.controller.js';
import {
  adjustLoyaltyHandler,
  getGuestLoyaltyHandler,
  redeemLoyaltyHandler,
} from '../loyalty/loyalty.controller.js';

const router = Router();

router.use(authenticate);

// Visibility filtering for hotel-scoped staff happens inside searchGuests/getGuestById.
router.get('/', listHandler);
router.post('/', requirePermission('guest.create'), createHandler);
router.get('/:id', getHandler);
router.patch('/:id', requirePermission('guest.edit'), updateHandler);
router.delete('/:id', requirePermission('guest.delete'), deleteHandler);
router.post('/:id/merge', requirePermission('guest.merge'), mergeHandler);
router.get('/:id/stays', staysHandler);

router.get('/:id/notes', listNotesHandler);
router.post('/:id/notes', requirePermission('guest.edit'), addNoteHandler);
router.put('/:id/consents', requirePermission('guest.edit'), putConsentsHandler);

router.get('/:id/documents', requirePermission('guest_document.read'), listDocsHandler);
router.post('/:id/documents', requirePermission('guest_document.create'), createDocHandler);
router.get('/:id/documents/:docId/reveal', requirePermission('guest_document.read'), revealDocHandler);
router.delete('/:id/documents/:docId', requirePermission('guest_document.delete'), deleteDocHandler);

router.get('/:id/loyalty', requirePermission('loyalty.read'), getGuestLoyaltyHandler);
router.post('/:id/loyalty/redeem', requirePermission('loyalty.redeem'), redeemLoyaltyHandler);
router.post('/:id/loyalty/adjust', requirePermission('loyalty.adjust'), adjustLoyaltyHandler);

export default router;
