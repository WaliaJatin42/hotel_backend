import { parseOrThrow } from '../../common/validation.js';
import * as s from './guest-experience.schema.js';
import * as svc from './guest-experience.service.js';

export const createPortalLink = async (req, res) => res.status(201).json({ data: await svc.createPortalLink(req.params.hotelId, parseOrThrow(s.createPortalLinkSchema, req.body), req.user.id) });
export const submitPreCheckin = async (req, res) => res.json({ data: await svc.submitPreCheckin(req.params.token, parseOrThrow(s.submitPreCheckinSchema, req.body)) });
export const listConversations = async (req, res) => res.json({ data: await svc.listConversations(req.params.hotelId, req.query.status) });
export const createConversation = async (req, res) => res.status(201).json({ data: await svc.createConversation(req.params.hotelId, parseOrThrow(s.createConversationSchema, req.body), req.user.id) });
export const sendConversationMessage = async (req, res) => res.status(201).json({ data: await svc.sendConversationMessage(req.params.hotelId, req.params.id, parseOrThrow(s.sendConversationMessageSchema, req.body), req.user.id) });
export const createRoomQr = async (req, res) => res.status(201).json({ data: await svc.createRoomQr(req.params.hotelId, parseOrThrow(s.createRoomQrSchema, req.body), req.user.id) });

export const listReviewSources = async (req, res) => res.json({ data: await svc.listReviewSources(req.params.hotelId) });
export const createReviewSource = async (req, res) => res.status(201).json({ data: await svc.createReviewSource(req.params.hotelId, parseOrThrow(s.createReviewSourceSchema, req.body), req.user.id) });
export const listReviews = async (req, res) => res.json({ data: await svc.listReviews(req.params.hotelId) });
export const createReview = async (req, res) => res.status(201).json({ data: await svc.createReview(req.params.hotelId, parseOrThrow(s.createReviewSchema, req.body), req.user.id) });
export const createReviewResponse = async (req, res) => res.status(201).json({ data: await svc.createReviewResponse(req.params.hotelId, req.params.id, parseOrThrow(s.createReviewResponseSchema, req.body), req.user.id) });

export const listCases = async (req, res) => res.json({ data: await svc.listCases(req.params.hotelId) });
export const createCase = async (req, res) => res.status(201).json({ data: await svc.createCase(req.params.hotelId, parseOrThrow(s.createCaseSchema, req.body), req.user.id) });
export const updateCase = async (req, res) => res.json({ data: await svc.updateCase(req.params.hotelId, req.params.id, parseOrThrow(s.updateCaseSchema, req.body), req.user.id) });

export const listPartnerHotels = async (req, res) => res.json({ data: await svc.listPartnerHotels(req.params.hotelId) });
export const createPartnerHotel = async (req, res) => res.status(201).json({ data: await svc.createPartnerHotel(req.params.hotelId, parseOrThrow(s.createPartnerHotelSchema, req.body), req.user.id) });
export const listRelocations = async (req, res) => res.json({ data: await svc.listRelocations(req.params.hotelId) });
export const createRelocation = async (req, res) => res.status(201).json({ data: await svc.createRelocation(req.params.hotelId, parseOrThrow(s.createRelocationSchema, req.body), req.user.id) });
export const approveRelocation = async (req, res) => res.json({ data: await svc.approveRelocation(req.params.hotelId, req.params.id, req.user.id) });

export const listConciergeServices = async (req, res) => res.json({ data: await svc.listConciergeServices(req.params.hotelId) });
export const createConciergeService = async (req, res) => res.status(201).json({ data: await svc.createConciergeService(req.params.hotelId, parseOrThrow(s.createConciergeServiceSchema, req.body), req.user.id) });
export const listServiceBookings = async (req, res) => res.json({ data: await svc.listServiceBookings(req.params.hotelId) });
export const createServiceBooking = async (req, res) => res.status(201).json({ data: await svc.createServiceBooking(req.params.hotelId, parseOrThrow(s.createServiceBookingSchema, req.body), req.user.id) });
export const listParkingSlots = async (req, res) => res.json({ data: await svc.listParkingSlots(req.params.hotelId) });
export const createParkingSlot = async (req, res) => res.status(201).json({ data: await svc.createParkingSlot(req.params.hotelId, parseOrThrow(s.createParkingSlotSchema, req.body), req.user.id) });
export const assignParking = async (req, res) => res.status(201).json({ data: await svc.assignParking(req.params.hotelId, parseOrThrow(s.createParkingAssignmentSchema, req.body), req.user.id) });

export const listLaundryItemTypes = async (req, res) => res.json({ data: await svc.listLaundryItemTypes(req.params.hotelId) });
export const createLaundryItemType = async (req, res) => res.status(201).json({ data: await svc.createLaundryItemType(req.params.hotelId, parseOrThrow(s.createLaundryItemTypeSchema, req.body), req.user.id) });
export const listLaundryOrders = async (req, res) => res.json({ data: await svc.listLaundryOrders(req.params.hotelId) });
export const createLaundryOrder = async (req, res) => res.status(201).json({ data: await svc.createLaundryOrder(req.params.hotelId, parseOrThrow(s.createLaundryOrderSchema, req.body), req.user.id) });
export const deliverLaundryOrder = async (req, res) => res.json({ data: await svc.deliverLaundryOrder(req.params.hotelId, req.params.id, req.user.id) });
export const createLaundryClaim = async (req, res) => res.status(201).json({ data: await svc.createLaundryClaim(req.params.hotelId, req.params.id, parseOrThrow(s.createLaundryClaimSchema, req.body), req.user.id) });

export const listWellnessServices = async (req, res) => res.json({ data: await svc.listWellnessServices(req.params.hotelId) });
export const createWellnessService = async (req, res) => res.status(201).json({ data: await svc.createWellnessService(req.params.hotelId, parseOrThrow(s.createWellnessServiceSchema, req.body), req.user.id) });
export const listWellnessResources = async (req, res) => res.json({ data: await svc.listWellnessResources(req.params.hotelId) });
export const createWellnessResource = async (req, res) => res.status(201).json({ data: await svc.createWellnessResource(req.params.hotelId, parseOrThrow(s.createWellnessResourceSchema, req.body), req.user.id) });
export const listAppointments = async (req, res) => res.json({ data: await svc.listAppointments(req.params.hotelId) });
export const createAppointment = async (req, res) => res.status(201).json({ data: await svc.createAppointment(req.params.hotelId, parseOrThrow(s.createAppointmentSchema, req.body), req.user.id) });
export const createMembership = async (req, res) => res.status(201).json({ data: await svc.createMembership(parseOrThrow(s.createMembershipSchema, req.body), req.user.id) });

export const lookupBarcode = async (req, res) => res.json({ data: await svc.lookupBarcode(req.params.barcode) });
export const upsertBarcode = async (req, res) => res.json({ data: await svc.upsertBarcode(parseOrThrow(s.upsertBarcodeSchema, req.body), req.user.id) });
export const listPosReturns = async (req, res) => res.json({ data: await svc.listPosReturns(req.params.hotelId) });
export const createPosReturn = async (req, res) => res.status(201).json({ data: await svc.createPosReturn(req.params.hotelId, parseOrThrow(s.createPosReturnSchema, req.body), req.user.id) });
export const approvePosReturn = async (req, res) => res.json({ data: await svc.approvePosReturn(req.params.hotelId, req.params.id, req.user.id) });
