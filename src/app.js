import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import pinoHttp from 'pino-http';

import authRoutes from './modules/auth/auth.routes.js';
import usersRoutes from './modules/users/users.routes.js';
import rolesRoutes from './modules/roles/roles.routes.js';
import permissionsRoutes from './modules/permissions/permissions.routes.js';
import hotelsRoutes from './modules/hotels/hotels.routes.js';
import amenitiesRoutes, { hotelAmenitiesRouter } from './modules/amenities/amenities.routes.js';
import { buildingsRouter, floorsRouter } from './modules/structure/structure.routes.js';
import roomTypesRoutes from './modules/room-types/room-types.routes.js';
import roomsRoutes from './modules/rooms/rooms.routes.js';
import taxRulesRoutes from './modules/tax-rules/tax-rules.routes.js';
import hotelSettingsRoutes from './modules/hotel-settings/hotel-settings.routes.js';
import cancellationPoliciesRoutes from './modules/cancellation-policies/cancellation-policies.routes.js';
import ratePlansRoutes from './modules/rate-plans/rate-plans.routes.js';
import inventoryRoutes from './modules/inventory/inventory.routes.js';
import { dailyRatesRouter, seasonsRouter } from './modules/rates/rates.routes.js';
import { packagesRouter, promotionsRouter } from './modules/promotions/promotions.routes.js';
import { availabilityRouter, quoteRouter } from './modules/pricing/pricing.routes.js';
import { holdsRouter, reservationsRouter } from './modules/reservations/reservations.routes.js';
import groupBookingsRoutes from './modules/group-bookings/group-bookings.routes.js';
import waitlistRoutes from './modules/waitlist/waitlist.routes.js';
import companiesRoutes from './modules/companies/companies.routes.js';
import guestsRoutes from './modules/guests/guests.routes.js';
import { loyaltyTiersRouter } from './modules/loyalty/loyalty.routes.js';
import feedbackRoutes from './modules/feedback/feedback.routes.js';
import {
  frontDeskRouter,
  guestRequestsRouter,
  handoverNotesRouter,
  keysRouter,
  staysRouter,
} from './modules/front-desk/front-desk.routes.js';
import {
  chargeCodesRouter,
  folioEntriesRouter,
  foliosRouter,
  invoicesRouter,
  nightAuditRouter,
  paymentsRouter,
  paymentWebhooksRouter,
} from './modules/billing/billing.routes.js';
import {
  hkTasksRouter,
  housekeepingRouter,
  linenItemsRouter,
  linenMovementsRouter,
  linenStockRouter,
  lostFoundRouter,
  roomBlocksRouter,
  roomHkStateRouter,
} from './modules/housekeeping/housekeeping.routes.js';
import {
  assetsRouter,
  pmSchedulesRouter,
  vendorsRouter,
  workOrdersRouter,
} from './modules/maintenance/maintenance.routes.js';
import {
  banquetEventsRouter,
  banquetHallsRouter,
  diningTablesRouter,
  kitchenKotsRouter,
  outletsRouter,
  posOrdersRouter,
  tableReservationsRouter,
} from './modules/pos/pos.routes.js';
import {
  goodsReceiptsRouter,
  purchaseOrdersRouter,
  recipesRouter,
  requisitionsRouter,
  stockCountsRouter,
  stockItemsRouter,
  stockLevelsRouter,
  stockMovementsRouter,
  stockOpsRouter,
  stockReportsRouter,
  storesRouter,
} from './modules/procurement/procurement.routes.js';
import {
  hotelNotificationsRouter,
  meNotificationsRouter,
  notificationProvidersRouter,
  notificationRulesRouter,
  notificationTemplatesRouter,
  notificationWebhooksRouter,
  unsubscribeRouter,
} from './modules/notifications/notifications.routes.js';
import {
  exchangeRatesRouter,
  hotelDashboardRouter,
  hotelReportsRouter,
  hotelStatsRouter,
  reportRunsRouter,
  reportsCatalogRouter,
  savedReportsRouter,
} from './modules/reports/reports.routes.js';
import {
  apiKeysRouter,
  channelHealthRouter,
  channelReservationsRouter,
  channelsRouter,
  channelWebhooksRouter,
  hotelChannelsRouter,
  publicBookingRouter,
} from './modules/distribution/distribution.routes.js';
import {
  accountingRouter,
  agentLocksRouter,
  integrationsRouter,
  lockAgentsRouter,
  lockCommandsRouter,
  statutoryRouter,
  webhookDeliveriesRouter,
  webhookSubscriptionsRouter,
} from './modules/integrations/integrations.routes.js';
import {
  departmentsRouter,
  designationsRouter,
  employeesRouter,
  hotelAttendanceRouter,
  hotelLeaveRequestsRouter,
  leaveTypesRouter,
  meHrRouter,
  payrollRunsRouter,
  rosterRouter,
  shiftTemplatesRouter,
} from './modules/hr/hr.routes.js';
import {
  authSecurityRouter,
  meSecurityRouter,
  securityAuditRouter,
  userSecurityAdminRouter,
} from './modules/security/security.routes.js';
import {
  approvalPoliciesRouter,
  approvalsRouter,
  hotelApprovalsRouter,
} from './modules/approvals/approvals.routes.js';
import {
  featureFlagsRouter,
  hotelConfigRouter,
  numberingRouter,
  settingsAdminRouter,
} from './modules/settings/settings.routes.js';
import importsRouter from './modules/imports/imports.routes.js';
import {
  financeGlobalRouter,
  hotelFinanceRouter,
  intercompanyRouter,
  legalEntitiesRouter,
  ownersRouter,
  taxJurisdictionsRouter,
} from './modules/finance/finance.routes.js';
import {
  agentsRouter,
  hotelCommercialRouter,
  salesActivitiesRouter,
} from './modules/commercial/commercial.routes.js';
import {
  hotelGuestExperienceRouter,
  membershipsRouter,
  publicGuestPortalRouter,
  retailGlobalRouter,
} from './modules/guest-experience/guest-experience.routes.js';
import {
  hotelOpsSafetyRouter,
  opsGlobalRouter,
} from './modules/operations-safety/operations-safety.routes.js';
import {
  hotelWorkplaceRouter,
  workplaceGlobalRouter,
} from './modules/workplace/workplace.routes.js';
import {
  hotelSyncRouter,
  platformRouter,
} from './modules/platform/platform.routes.js';

const app = express();

app.use(helmet());
app.use(cors({ origin: true, credentials: true }));
app.use(
  express.json({
    limit: '1mb',
    verify: (req, _res, buf) => {
      if (req.originalUrl?.startsWith('/webhooks/')) {
        req.rawBody = buf.toString('utf8');
      }
    },
  })
);
app.use(cookieParser());
app.use(
  pinoHttp({
    redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
  })
);

app.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});

app.use('/auth', authRoutes);
app.use('/auth', authSecurityRouter);
app.use('/users', usersRoutes);
app.use('/users', userSecurityAdminRouter);
app.use('/security', securityAuditRouter);
app.use('/roles', rolesRoutes);
app.use('/permission-groups', permissionsRoutes);
app.use('/amenities', amenitiesRoutes);
app.use('/hotels', hotelsRoutes);
app.use('/hotels/:hotelId/amenities', hotelAmenitiesRouter);
app.use('/hotels/:hotelId/buildings', buildingsRouter);
app.use('/hotels/:hotelId/floors', floorsRouter);
app.use('/hotels/:hotelId/room-types', roomTypesRoutes);
app.use('/hotels/:hotelId/rooms', roomsRoutes);
app.use('/hotels/:hotelId/tax-rules', taxRulesRoutes);
app.use('/hotels/:hotelId/settings', hotelSettingsRoutes);
app.use('/hotels/:hotelId/cancellation-policies', cancellationPoliciesRoutes);
app.use('/hotels/:hotelId/rate-plans', ratePlansRoutes);
app.use('/hotels/:hotelId/inventory', inventoryRoutes);
app.use('/hotels/:hotelId/seasons', seasonsRouter);
app.use('/hotels/:hotelId/daily-rates', dailyRatesRouter);
app.use('/hotels/:hotelId/promotions', promotionsRouter);
app.use('/hotels/:hotelId/packages', packagesRouter);
app.use('/hotels/:hotelId/quote', quoteRouter);
app.use('/hotels/:hotelId/availability', availabilityRouter);
app.use('/hotels/:hotelId/holds', holdsRouter);
app.use('/hotels/:hotelId/reservations', reservationsRouter);
app.use('/hotels/:hotelId/group-bookings', groupBookingsRoutes);
app.use('/hotels/:hotelId/waitlist', waitlistRoutes);
app.use('/hotels/:hotelId/feedback', feedbackRoutes);
app.use('/hotels/:hotelId/front-desk', frontDeskRouter);
app.use('/hotels/:hotelId/stays', staysRouter);
app.use('/hotels/:hotelId/keys', keysRouter);
app.use('/hotels/:hotelId/guest-requests', guestRequestsRouter);
app.use('/hotels/:hotelId/handover-notes', handoverNotesRouter);
app.use('/hotels/:hotelId/charge-codes', chargeCodesRouter);
app.use('/hotels/:hotelId/folios', foliosRouter);
app.use('/hotels/:hotelId/folio-entries', folioEntriesRouter);
app.use('/hotels/:hotelId/payments', paymentsRouter);
app.use('/hotels/:hotelId/invoices', invoicesRouter);
app.use('/hotels/:hotelId/night-audit', nightAuditRouter);
app.use('/hotels/:hotelId/housekeeping', housekeepingRouter);
app.use('/hotels/:hotelId/hk-tasks', hkTasksRouter);
app.use('/hotels/:hotelId/room-blocks', roomBlocksRouter);
app.use('/hotels/:hotelId/linen-items', linenItemsRouter);
app.use('/hotels/:hotelId/linen-movements', linenMovementsRouter);
app.use('/hotels/:hotelId/linen-stock', linenStockRouter);
app.use('/hotels/:hotelId/lost-found', lostFoundRouter);
app.use('/hotels/:hotelId/rooms', roomHkStateRouter);
app.use('/hotels/:hotelId/assets', assetsRouter);
app.use('/hotels/:hotelId/pm-schedules', pmSchedulesRouter);
app.use('/hotels/:hotelId/work-orders', workOrdersRouter);
app.use('/hotels/:hotelId/outlets', outletsRouter);
app.use('/hotels/:hotelId/dining-tables', diningTablesRouter);
app.use('/hotels/:hotelId/pos/orders', posOrdersRouter);
app.use('/hotels/:hotelId/kitchen/kots', kitchenKotsRouter);
app.use('/hotels/:hotelId/table-reservations', tableReservationsRouter);
app.use('/hotels/:hotelId/banquet-halls', banquetHallsRouter);
app.use('/hotels/:hotelId/banquet-events', banquetEventsRouter);
app.use('/hotels/:hotelId/stores', storesRouter);
app.use('/hotels/:hotelId/stock-levels', stockLevelsRouter);
app.use('/hotels/:hotelId/stock-movements', stockMovementsRouter);
app.use('/hotels/:hotelId/stock', stockOpsRouter);
app.use('/hotels/:hotelId/stock-counts', stockCountsRouter);
app.use('/hotels/:hotelId/requisitions', requisitionsRouter);
app.use('/hotels/:hotelId/purchase-orders', purchaseOrdersRouter);
app.use('/hotels/:hotelId/goods-receipts', goodsReceiptsRouter);
app.use('/hotels/:hotelId/reports', stockReportsRouter);
app.use('/hotels/:hotelId/notifications', hotelNotificationsRouter);
app.use('/hotels/:hotelId/reports', hotelReportsRouter);
app.use('/hotels/:hotelId/dashboard', hotelDashboardRouter);
app.use('/hotels/:hotelId/stats', hotelStatsRouter);
app.use('/hotels/:hotelId/channels', hotelChannelsRouter);
app.use('/hotels/:hotelId/channel-reservations', channelReservationsRouter);
app.use('/hotels/:hotelId/channel-health', channelHealthRouter);
app.use('/hotels/:hotelId/api-keys', apiKeysRouter);
app.use('/hotels/:hotelId/integrations', integrationsRouter);
app.use('/hotels/:hotelId/accounting', accountingRouter);
app.use('/hotels/:hotelId/statutory', statutoryRouter);
app.use('/hotels/:hotelId/lock-agents', lockAgentsRouter);
app.use('/hotels/:hotelId/lock-commands', lockCommandsRouter);
app.use('/hotels/:hotelId/shift-templates', shiftTemplatesRouter);
app.use('/hotels/:hotelId/roster', rosterRouter);
app.use('/hotels/:hotelId/attendance', hotelAttendanceRouter);
app.use('/hotels/:hotelId/leave-requests', hotelLeaveRequestsRouter);
app.use('/hotels/:hotelId/payroll-runs', payrollRunsRouter);
app.use('/hotels/:hotelId/approvals', hotelApprovalsRouter);
app.use('/hotels/:hotelId/config', hotelConfigRouter);
app.use('/hotels/:hotelId/numbering', numberingRouter);
app.use('/approvals', approvalsRouter);
app.use('/approval-policies', approvalPoliciesRouter);
app.use('/settings', settingsAdminRouter);
app.use('/feature-flags', featureFlagsRouter);
app.use('/imports', importsRouter);
app.use('/agents/locks', agentLocksRouter);
app.use('/webhook-subscriptions', webhookSubscriptionsRouter);
app.use('/webhook-deliveries', webhookDeliveriesRouter);
app.use('/departments', departmentsRouter);
app.use('/designations', designationsRouter);
app.use('/employees', employeesRouter);
app.use('/leave-types', leaveTypesRouter);
app.use('/me', meHrRouter);
app.use('/me', meSecurityRouter);
app.use('/reports', reportsCatalogRouter);
app.use('/report-runs', reportRunsRouter);
app.use('/saved-reports', savedReportsRouter);
app.use('/exchange-rates', exchangeRatesRouter);
app.use('/channels', channelsRouter);
app.use('/public/v1', publicBookingRouter);
app.use('/stock-items', stockItemsRouter);
app.use('/recipes', recipesRouter);
app.use('/notification-templates', notificationTemplatesRouter);
app.use('/notification-rules', notificationRulesRouter);
app.use('/notification-providers', notificationProvidersRouter);
app.use('/me', meNotificationsRouter);
app.use('/unsubscribe', unsubscribeRouter);
app.use('/vendors', vendorsRouter);
app.use('/webhooks/payments', paymentWebhooksRouter);
app.use('/webhooks/notifications', notificationWebhooksRouter);
app.use('/webhooks/channels', channelWebhooksRouter);
app.use('/companies', companiesRoutes);
app.use('/guests', guestsRoutes);
app.use('/loyalty/tiers', loyaltyTiersRouter);

// Domains 20-62
app.use('/finance', financeGlobalRouter);
app.use('/legal-entities', legalEntitiesRouter);
app.use('/intercompany', intercompanyRouter);
app.use('/tax-jurisdictions', taxJurisdictionsRouter);
app.use('/owners', ownersRouter);
app.use('/hotels/:hotelId', hotelFinanceRouter);

app.use('/agents', agentsRouter);
app.use('/sales-activities', salesActivitiesRouter);
app.use('/hotels/:hotelId', hotelCommercialRouter);

app.use('/public/guest-portal', publicGuestPortalRouter);
app.use('/retail', retailGlobalRouter);
app.use('/memberships', membershipsRouter);
app.use('/hotels/:hotelId', hotelGuestExperienceRouter);

app.use('/ops', opsGlobalRouter);
app.use('/hotels/:hotelId', hotelOpsSafetyRouter);

app.use('/workplace', workplaceGlobalRouter);
app.use('/hotels/:hotelId', hotelWorkplaceRouter);

app.use('/platform', platformRouter);
app.use('/hotels/:hotelId/sync', hotelSyncRouter);

app.use((err, req, res, _next) => {
  const status = Number.isInteger(err.statusCode)
    ? err.statusCode
    : Number.isInteger(err.status)
      ? err.status
      : 500;

  if (status >= 500) {
    req.log?.error({ err }, 'Internal server error');
    return res.status(status).json({ error: 'Internal server error' });
  }

  const body = { error: err.message };
  if (err.details !== undefined) {
    body.details = err.details;
  }
  return res.status(status).json(body);
});

export default app;
