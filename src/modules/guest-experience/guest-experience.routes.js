import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import * as c from './guest-experience.controller.js';

export const publicGuestPortalRouter = Router();
publicGuestPortalRouter.post('/:token/precheckin', c.submitPreCheckin);

export const retailGlobalRouter = Router();
retailGlobalRouter.use(authenticate);
retailGlobalRouter.get('/barcodes/:barcode', requirePermission('retail_product.read'), c.lookupBarcode);
retailGlobalRouter.put('/barcodes', requirePermission('retail_product.edit'), c.upsertBarcode);

export const membershipsRouter = Router();
membershipsRouter.use(authenticate);
membershipsRouter.post('/', requirePermission('membership.create'), c.createMembership);

export const hotelGuestExperienceRouter = Router({ mergeParams: true });
hotelGuestExperienceRouter.use(authenticate);
hotelGuestExperienceRouter.post('/portal-links', requirePermission('guest_portal.edit_settings'), c.createPortalLink);
hotelGuestExperienceRouter.get('/conversations', requirePermission('conversation.read'), c.listConversations);
hotelGuestExperienceRouter.post('/conversations', requirePermission('conversation.reply'), c.createConversation);
hotelGuestExperienceRouter.post('/conversations/:id/messages', requirePermission('conversation.reply'), c.sendConversationMessage);
hotelGuestExperienceRouter.post('/room-qr-codes', requirePermission('kiosk.edit'), c.createRoomQr);

hotelGuestExperienceRouter.get('/review-sources', requirePermission('review_source.read'), c.listReviewSources);
hotelGuestExperienceRouter.post('/review-sources', requirePermission('review_source.edit'), c.createReviewSource);
hotelGuestExperienceRouter.get('/reviews', requirePermission('review.read'), c.listReviews);
hotelGuestExperienceRouter.post('/reviews', requirePermission('review.assign'), c.createReview);
hotelGuestExperienceRouter.post('/reviews/:id/respond', requirePermission('review.respond'), c.createReviewResponse);

hotelGuestExperienceRouter.get('/cases', requirePermission('case.read'), c.listCases);
hotelGuestExperienceRouter.post('/cases', requirePermission('case.create'), c.createCase);
hotelGuestExperienceRouter.patch('/cases/:id', requirePermission('case.edit'), c.updateCase);

hotelGuestExperienceRouter.get('/partner-hotels', requirePermission('partner_hotel.read'), c.listPartnerHotels);
hotelGuestExperienceRouter.post('/partner-hotels', requirePermission('partner_hotel.edit'), c.createPartnerHotel);
hotelGuestExperienceRouter.get('/relocations', requirePermission('relocation.read'), c.listRelocations);
hotelGuestExperienceRouter.post('/relocations', requirePermission('relocation.create'), c.createRelocation);
hotelGuestExperienceRouter.post('/relocations/:id/approve', requirePermission('relocation.approve'), c.approveRelocation);

hotelGuestExperienceRouter.get('/concierge-services', requirePermission('concierge.read'), c.listConciergeServices);
hotelGuestExperienceRouter.post('/concierge-services', requirePermission('concierge.create'), c.createConciergeService);
hotelGuestExperienceRouter.get('/service-bookings', requirePermission('concierge.read'), c.listServiceBookings);
hotelGuestExperienceRouter.post('/service-bookings', requirePermission('concierge.create'), c.createServiceBooking);
hotelGuestExperienceRouter.get('/parking-slots', requirePermission('parking.read'), c.listParkingSlots);
hotelGuestExperienceRouter.post('/parking-slots', requirePermission('parking.assign'), c.createParkingSlot);
hotelGuestExperienceRouter.post('/parking-assignments', requirePermission('parking.assign'), c.assignParking);

hotelGuestExperienceRouter.get('/laundry-item-types', requirePermission('laundry.read'), c.listLaundryItemTypes);
hotelGuestExperienceRouter.post('/laundry-item-types', requirePermission('laundry.edit'), c.createLaundryItemType);
hotelGuestExperienceRouter.get('/laundry-orders', requirePermission('laundry.read'), c.listLaundryOrders);
hotelGuestExperienceRouter.post('/laundry-orders', requirePermission('laundry.create'), c.createLaundryOrder);
hotelGuestExperienceRouter.post('/laundry-orders/:id/deliver', requirePermission('laundry.deliver'), c.deliverLaundryOrder);
hotelGuestExperienceRouter.post('/laundry-orders/:id/claims', requirePermission('laundry.claim'), c.createLaundryClaim);

hotelGuestExperienceRouter.get('/wellness-services', requirePermission('spa_service.read'), c.listWellnessServices);
hotelGuestExperienceRouter.post('/wellness-services', requirePermission('spa_service.create'), c.createWellnessService);
hotelGuestExperienceRouter.get('/wellness-resources', requirePermission('spa_service.read'), c.listWellnessResources);
hotelGuestExperienceRouter.post('/wellness-resources', requirePermission('spa_service.create'), c.createWellnessResource);
hotelGuestExperienceRouter.get('/appointments', requirePermission('appointment.read'), c.listAppointments);
hotelGuestExperienceRouter.post('/appointments', requirePermission('appointment.create'), c.createAppointment);

hotelGuestExperienceRouter.get('/pos-returns', requirePermission('pos_return.read'), c.listPosReturns);
hotelGuestExperienceRouter.post('/pos-returns', requirePermission('pos_return.create'), c.createPosReturn);
hotelGuestExperienceRouter.post('/pos-returns/:id/approve', requirePermission('pos_return.approve'), c.approvePosReturn);
