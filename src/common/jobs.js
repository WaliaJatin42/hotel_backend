import { query } from '../database/db.js';
import { addDays, getHotelLocalDate } from './dates.js';
import { generateInventory } from '../modules/inventory/inventory.service.js';
import { generateDailyRates } from '../modules/rates/rates.service.js';
import {
  processNoShows,
  releaseExpiredHolds,
} from '../modules/reservations/reservations.service.js';
import { releaseExpiredGroupBlocks } from '../modules/group-bookings/group-bookings.service.js';
import {
  expireWaitlistOffers,
  matchWaitlistEntries,
} from '../modules/waitlist/waitlist.service.js';
import {
  handleStayCheckedInEvent,
  reconcileFolioBalances,
} from '../modules/billing/billing.service.js';
import {
  generateDailyHousekeepingTasks,
  handleCheckoutHkEvent,
  handleRoomMovedHkEvent,
} from '../modules/housekeeping/housekeeping.service.js';
import {
  generatePreventiveWorkOrders,
  handleMaintenanceRequestEvent,
} from '../modules/maintenance/maintenance.service.js';
import { markTableReservationNoShows } from '../modules/pos/pos.service.js';
import {
  handlePosItemSoldEvent,
  reconcileStockLevels,
} from '../modules/procurement/procurement.service.js';
import {
  handleNotificationEvent,
  processQueuedNotifications,
} from '../modules/notifications/notifications.service.js';
import { handleAriChangedEvent } from '../modules/distribution/distribution.service.js';
import {
  enqueueWebhookDeliveries,
  handleStayCheckedInStatutory,
  processWebhookDeliveries,
} from '../modules/integrations/integrations.service.js';
import { expirePendingApprovals } from '../modules/approvals/approvals.service.js';
import { processPendingOutboxEvents, registerOutboxHandler } from './outbox.js';

let handlersRegistered = false;
export function registerDomainOutboxHandlers() {
  if (handlersRegistered) return;
  handlersRegistered = true;
  registerOutboxHandler('stay.checked_in', handleStayCheckedInEvent);
  registerOutboxHandler('stay.checked_in', handleStayCheckedInStatutory);
  registerOutboxHandler('stay.checked_out', handleCheckoutHkEvent);
  registerOutboxHandler('stay.room_moved', handleRoomMovedHkEvent);
  registerOutboxHandler('maintenance.request_created', handleMaintenanceRequestEvent);
  registerOutboxHandler('pos.item_sold', handlePosItemSoldEvent);
  registerOutboxHandler('ari.changed', handleAriChangedEvent);
  for (const eventKey of [
    'reservation.confirmed',
    'reservation.modified',
    'reservation.cancelled',
    'reservation.arrival_reminder',
    'stay.checked_in',
    'stay.survey_request',
    'invoice.issued',
    'stock.low',
    'maintenance.critical',
    'purchase_order.sent',
    'channel.conflict',
    'channel.paused',
  ]) {
    registerOutboxHandler(eventKey, handleNotificationEvent);
    registerOutboxHandler(eventKey, enqueueWebhookDeliveries);
  }
}

export async function extendRollingWindow(daysAhead = 540) {
  const { rows: hotels } = await query(
    `SELECT id, timezone FROM hotels WHERE deleted_at IS NULL AND status = 'active'`
  );

  for (const hotel of hotels) {
    const from = getHotelLocalDate(hotel.timezone);
    const to = addDays(from, daysAhead);
    await generateInventory(hotel.id, { from, to }, null);
    await generateDailyRates(hotel.id, { from, to }, null);
  }

  return { hotelsProcessed: hotels.length, daysAhead };
}

export {
  releaseExpiredHolds,
  processNoShows,
  releaseExpiredGroupBlocks,
  matchWaitlistEntries,
  expireWaitlistOffers,
};

export function startBackgroundJobs() {
  registerDomainOutboxHandlers();
  const runSafely = (name, fn) => async () => {
    try {
      await fn();
    } catch (err) {
      console.error(`Background job '${name}' failed:`, err);
    }
  };

  const timers = [
    setInterval(runSafely('processPendingOutboxEvents', () => processPendingOutboxEvents(50)), 30_000),
    setInterval(runSafely('processQueuedNotifications', () => processQueuedNotifications(50)), 15_000),
    setInterval(runSafely('processWebhookDeliveries', () => processWebhookDeliveries(50)), 15_000),
    setInterval(runSafely('expirePendingApprovals', () => expirePendingApprovals()), 15 * 60_000),
    setInterval(runSafely('releaseExpiredHolds', releaseExpiredHolds), 60_000),
    setInterval(runSafely('expireWaitlistOffers', expireWaitlistOffers), 5 * 60_000),
    setInterval(runSafely('matchWaitlistEntries', () => matchWaitlistEntries()), 5 * 60_000),
    setInterval(runSafely('releaseExpiredGroupBlocks', () => releaseExpiredGroupBlocks()), 60 * 60_000),
    setInterval(runSafely('generateDailyHousekeepingTasks', () => generateDailyHousekeepingTasks()), 24 * 60 * 60_000),
    setInterval(runSafely('generatePreventiveWorkOrders', () => generatePreventiveWorkOrders()), 24 * 60 * 60_000),
    setInterval(runSafely('markTableReservationNoShows', () => markTableReservationNoShows(30)), 15 * 60_000),
    setInterval(runSafely('reconcileFolioBalances', () => reconcileFolioBalances()), 24 * 60 * 60_000),
    setInterval(runSafely('reconcileStockLevels', () => reconcileStockLevels()), 24 * 60 * 60_000),
    setInterval(runSafely('extendRollingWindow', () => extendRollingWindow(540)), 24 * 60 * 60_000),
  ];

  for (const timer of timers) {
    timer.unref();
  }

  return () => {
    for (const timer of timers) {
      clearInterval(timer);
    }
  };
}
