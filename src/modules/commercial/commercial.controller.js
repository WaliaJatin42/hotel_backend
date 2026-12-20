import { parseOrThrow } from '../../common/validation.js';
import * as s from './commercial.schema.js';
import * as svc from './commercial.service.js';

export const listCompetitors = async (req, res) => res.json({ data: await svc.listCompetitors(req.params.hotelId) });
export const createCompetitor = async (req, res) => res.status(201).json({ data: await svc.createCompetitor(req.params.hotelId, parseOrThrow(s.createCompetitorSchema, req.body), req.user.id) });
export const recordCompetitorRate = async (req, res) => res.status(201).json({ data: await svc.recordCompetitorRate(req.params.hotelId, req.params.id, parseOrThrow(s.recordCompetitorRateSchema, req.body), req.user.id) });
export const listMarketEvents = async (req, res) => res.json({ data: await svc.listMarketEvents(req.params.hotelId) });
export const createMarketEvent = async (req, res) => res.status(201).json({ data: await svc.createMarketEvent(req.params.hotelId, parseOrThrow(s.createMarketEventSchema, req.body), req.user.id) });
export const listPricingRules = async (req, res) => res.json({ data: await svc.listPricingRules(req.params.hotelId) });
export const createPricingRule = async (req, res) => res.status(201).json({ data: await svc.createPricingRule(req.params.hotelId, parseOrThrow(s.createPricingRuleSchema, req.body), req.user.id) });
export const listRateRecommendations = async (req, res) => res.json({ data: await svc.listRateRecommendations(req.params.hotelId, req.query.status) });
export const createRateRecommendation = async (req, res) => res.status(201).json({ data: await svc.createRateRecommendation(req.params.hotelId, parseOrThrow(s.createRateRecommendationSchema, req.body), req.user.id) });
export const approveRateRecommendation = async (req, res) => res.json({ data: await svc.decideRateRecommendation(req.params.hotelId, req.params.id, 'approve', req.user.id) });
export const rejectRateRecommendation = async (req, res) => res.json({ data: await svc.decideRateRecommendation(req.params.hotelId, req.params.id, 'reject', req.user.id) });

export const listLeads = async (req, res) => res.json({ data: await svc.listLeads(req.params.hotelId) });
export const createLead = async (req, res) => res.status(201).json({ data: await svc.createLead(req.params.hotelId, parseOrThrow(s.createLeadSchema, req.body), req.user.id) });
export const updateLeadStage = async (req, res) => res.json({ data: await svc.updateLeadStage(req.params.hotelId, req.params.id, parseOrThrow(s.updateLeadStageSchema, req.body), req.user.id) });
export const createSalesActivity = async (req, res) => res.status(201).json({ data: await svc.createSalesActivity(parseOrThrow(s.createSalesActivitySchema, req.body), req.user.id) });
export const listAgents = async (_req, res) => res.json({ data: await svc.listAgents() });
export const createAgent = async (req, res) => res.status(201).json({ data: await svc.createAgent(parseOrThrow(s.createAgentSchema, req.body), req.user.id) });
export const listContracts = async (req, res) => res.json({ data: await svc.listContracts(req.params.hotelId) });
export const createContract = async (req, res) => res.status(201).json({ data: await svc.createContract(req.params.hotelId, parseOrThrow(s.createContractSchema, req.body), req.user.id) });
export const approveContract = async (req, res) => res.json({ data: await svc.approveContract(req.params.hotelId, req.params.id, req.user.id) });
export const listCommissions = async (req, res) => res.json({ data: await svc.listCommissions(req.params.hotelId) });
export const approveCommission = async (req, res) => res.json({ data: await svc.approveCommission(req.params.hotelId, req.params.id, req.user.id) });
export const listProposals = async (req, res) => res.json({ data: await svc.listProposals(req.params.hotelId) });
export const createProposal = async (req, res) => res.status(201).json({ data: await svc.createProposal(req.params.hotelId, parseOrThrow(s.createProposalSchema, req.body), req.user.id) });

export const listSegments = async (req, res) => res.json({ data: await svc.listSegments(req.params.hotelId) });
export const createSegment = async (req, res) => res.status(201).json({ data: await svc.createSegment(req.params.hotelId, parseOrThrow(s.createSegmentSchema, req.body), req.user.id) });
export const listCampaigns = async (req, res) => res.json({ data: await svc.listCampaigns(req.params.hotelId) });
export const createCampaign = async (req, res) => res.status(201).json({ data: await svc.createCampaign(req.params.hotelId, parseOrThrow(s.createCampaignSchema, req.body), req.user.id) });
export const launchCampaign = async (req, res) => res.json({ data: await svc.launchCampaign(req.params.hotelId, req.params.id, req.user.id) });

export const listUpsellOffers = async (req, res) => res.json({ data: await svc.listUpsellOffers(req.params.hotelId) });
export const createUpsellOffer = async (req, res) => res.status(201).json({ data: await svc.createUpsellOffer(req.params.hotelId, parseOrThrow(s.createUpsellOfferSchema, req.body), req.user.id) });
export const listUpsellOrders = async (req, res) => res.json({ data: await svc.listUpsellOrders(req.params.hotelId) });
export const createUpsellOrder = async (req, res) => res.status(201).json({ data: await svc.createUpsellOrder(req.params.hotelId, parseOrThrow(s.createUpsellOrderSchema, req.body), req.user.id) });
export const fulfilUpsellOrder = async (req, res) => res.json({ data: await svc.fulfilUpsellOrder(req.params.hotelId, req.params.id, req.user.id) });

export const upsertHallLayout = async (req, res) => res.json({ data: await svc.upsertHallLayout(req.params.hotelId, req.params.hallId, parseOrThrow(s.upsertHallLayoutSchema, req.body), req.user.id) });
export const listEventEquipment = async (req, res) => res.json({ data: await svc.listEventEquipment(req.params.hotelId) });
export const createEventEquipment = async (req, res) => res.status(201).json({ data: await svc.createEventEquipment(req.params.hotelId, parseOrThrow(s.createEventEquipmentSchema, req.body), req.user.id) });
export const bookEventEquipment = async (req, res) => res.status(201).json({ data: await svc.bookEventEquipment(req.params.hotelId, req.params.eventId, parseOrThrow(s.bookEventEquipmentSchema, req.body), req.user.id) });
export const listEventAgenda = async (req, res) => res.json({ data: await svc.listEventAgenda(req.params.hotelId, req.params.eventId) });
export const createEventAgendaItem = async (req, res) => res.status(201).json({ data: await svc.createEventAgendaItem(req.params.hotelId, req.params.eventId, parseOrThrow(s.createEventAgendaItemSchema, req.body), req.user.id) });
