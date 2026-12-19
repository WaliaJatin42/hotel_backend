import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requireGlobalPermission, requirePermission } from '../../common/permissions.js';
import * as ctrl from './distribution.controller.js';
import { requireApiKey } from './distribution.service.js';

export const channelsRouter = Router();
channelsRouter.use(authenticate);
channelsRouter.get('/', requireGlobalPermission('channel.read'), ctrl.listChannelsHandler);
channelsRouter.post('/', requireGlobalPermission('channel.create'), ctrl.createChannelHandler);
channelsRouter.patch('/:id', requireGlobalPermission('channel.edit'), ctrl.updateChannelHandler);

export const hotelChannelsRouter = Router({ mergeParams: true });
hotelChannelsRouter.use(authenticate);
hotelChannelsRouter.get('/', requirePermission('channel.read'), ctrl.listHotelChannelsHandler);
hotelChannelsRouter.post('/', requirePermission('channel.create'), ctrl.createHotelChannelHandler);
hotelChannelsRouter.patch('/:id', requirePermission('channel.edit'), ctrl.updateHotelChannelHandler);
hotelChannelsRouter.delete('/:id', requirePermission('channel.delete'), ctrl.deleteHotelChannelHandler);
hotelChannelsRouter.post('/:id/test', requirePermission('channel.edit'), ctrl.testHotelChannelHandler);
hotelChannelsRouter.put('/:id/room-mappings', requirePermission('channel_mapping.edit'), ctrl.setRoomMappingsHandler);
hotelChannelsRouter.put('/:id/rate-mappings', requirePermission('channel_mapping.edit'), ctrl.setRateMappingsHandler);
hotelChannelsRouter.post('/:id/sync', requirePermission('channel_sync.run'), ctrl.syncChannelHandler);
hotelChannelsRouter.get('/:id/messages', requirePermission('channel_sync.read'), ctrl.listChannelMessagesHandler);

export const channelReservationsRouter = Router({ mergeParams: true });
channelReservationsRouter.use(authenticate);
channelReservationsRouter.get('/', requirePermission('channel_sync.read'), ctrl.listChannelReservationsHandler);

export const channelHealthRouter = Router({ mergeParams: true });
channelHealthRouter.use(authenticate);
channelHealthRouter.get('/', requirePermission('channel_sync.read'), ctrl.channelHealthHandler);

export const apiKeysRouter = Router({ mergeParams: true });
apiKeysRouter.use(authenticate);
apiKeysRouter.get('/', requirePermission('api_key.read'), ctrl.listApiKeysHandler);
apiKeysRouter.post('/', requirePermission('api_key.create'), ctrl.createApiKeyHandler);
apiKeysRouter.delete('/:id', requirePermission('api_key.revoke'), ctrl.revokeApiKeyHandler);

export const channelWebhooksRouter = Router();
channelWebhooksRouter.post('/:channelCode', ctrl.channelWebhookHandler);

export const publicBookingRouter = Router();
publicBookingRouter.get('/hotels/:code/availability', requireApiKey('search'), ctrl.publicAvailabilityHandler);
publicBookingRouter.post('/hotels/:code/quote', requireApiKey('quote'), ctrl.publicQuoteHandler);
publicBookingRouter.post('/hotels/:code/bookings', requireApiKey('book'), ctrl.publicBookingHandler);
