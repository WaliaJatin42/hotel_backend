import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import * as c from './commercial.controller.js';

export const agentsRouter = Router();
agentsRouter.use(authenticate);
agentsRouter.get('/', requirePermission('agent.read'), c.listAgents);
agentsRouter.post('/', requirePermission('agent.create'), c.createAgent);

export const salesActivitiesRouter = Router();
salesActivitiesRouter.use(authenticate);
salesActivitiesRouter.post('/', requirePermission('lead.edit'), c.createSalesActivity);

export const hotelCommercialRouter = Router({ mergeParams: true });
hotelCommercialRouter.use(authenticate);
hotelCommercialRouter.get('/competitors', requirePermission('competitor.read'), c.listCompetitors);
hotelCommercialRouter.post('/competitors', requirePermission('competitor.edit'), c.createCompetitor);
hotelCommercialRouter.post('/competitors/:id/rates', requirePermission('competitor.edit'), c.recordCompetitorRate);
hotelCommercialRouter.get('/market-events', requirePermission('revenue.read'), c.listMarketEvents);
hotelCommercialRouter.post('/market-events', requirePermission('revenue.edit_rules'), c.createMarketEvent);
hotelCommercialRouter.get('/pricing-rules', requirePermission('revenue.read'), c.listPricingRules);
hotelCommercialRouter.post('/pricing-rules', requirePermission('revenue.edit_rules'), c.createPricingRule);
hotelCommercialRouter.get('/rate-recommendations', requirePermission('revenue.read'), c.listRateRecommendations);
hotelCommercialRouter.post('/rate-recommendations', requirePermission('revenue.edit_rules'), c.createRateRecommendation);
hotelCommercialRouter.post('/rate-recommendations/:id/approve', requirePermission('revenue.approve'), c.approveRateRecommendation);
hotelCommercialRouter.post('/rate-recommendations/:id/reject', requirePermission('revenue.approve'), c.rejectRateRecommendation);

hotelCommercialRouter.get('/leads', requirePermission('lead.read'), c.listLeads);
hotelCommercialRouter.post('/leads', requirePermission('lead.create'), c.createLead);
hotelCommercialRouter.patch('/leads/:id/stage', requirePermission('lead.edit'), c.updateLeadStage);
hotelCommercialRouter.get('/contracts', requirePermission('contract.read'), c.listContracts);
hotelCommercialRouter.post('/contracts', requirePermission('contract.create'), c.createContract);
hotelCommercialRouter.post('/contracts/:id/approve', requirePermission('contract.approve'), c.approveContract);
hotelCommercialRouter.get('/commissions', requirePermission('commission.read'), c.listCommissions);
hotelCommercialRouter.post('/commissions/:id/approve', requirePermission('commission.approve'), c.approveCommission);
hotelCommercialRouter.get('/proposals', requirePermission('proposal.read'), c.listProposals);
hotelCommercialRouter.post('/proposals', requirePermission('proposal.create'), c.createProposal);

hotelCommercialRouter.get('/segments', requirePermission('segment.read'), c.listSegments);
hotelCommercialRouter.post('/segments', requirePermission('segment.create'), c.createSegment);
hotelCommercialRouter.get('/campaigns', requirePermission('campaign.read'), c.listCampaigns);
hotelCommercialRouter.post('/campaigns', requirePermission('campaign.create'), c.createCampaign);
hotelCommercialRouter.post('/campaigns/:id/launch', requirePermission('campaign.send'), c.launchCampaign);

hotelCommercialRouter.get('/upsell-offers', requirePermission('upsell_offer.read'), c.listUpsellOffers);
hotelCommercialRouter.post('/upsell-offers', requirePermission('upsell_offer.create'), c.createUpsellOffer);
hotelCommercialRouter.get('/upsell-orders', requirePermission('upsell_order.read'), c.listUpsellOrders);
hotelCommercialRouter.post('/upsell-orders', requirePermission('upsell_order.create'), c.createUpsellOrder);
hotelCommercialRouter.post('/upsell-orders/:id/fulfil', requirePermission('upsell_order.fulfil'), c.fulfilUpsellOrder);

hotelCommercialRouter.put('/banquet-halls/:hallId/layouts', requirePermission('event_order.edit'), c.upsertHallLayout);
hotelCommercialRouter.get('/event-equipment', requirePermission('event_equipment.read'), c.listEventEquipment);
hotelCommercialRouter.post('/event-equipment', requirePermission('event_equipment.edit'), c.createEventEquipment);
hotelCommercialRouter.post('/banquet-events/:eventId/equipment', requirePermission('event_order.edit'), c.bookEventEquipment);
hotelCommercialRouter.get('/banquet-events/:eventId/agenda', requirePermission('event_order.read'), c.listEventAgenda);
hotelCommercialRouter.post('/banquet-events/:eventId/agenda', requirePermission('event_order.edit'), c.createEventAgendaItem);
