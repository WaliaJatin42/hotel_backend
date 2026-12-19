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
app.use('/users', usersRoutes);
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
app.use('/webhooks/payments', paymentWebhooksRouter);
app.use('/companies', companiesRoutes);
app.use('/guests', guestsRoutes);
app.use('/loyalty/tiers', loyaltyTiersRouter);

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

  return res.status(status).json({ error: err.message });
});

export default app;
