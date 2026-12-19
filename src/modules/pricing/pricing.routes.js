import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import { availabilityHandler, quoteHandler } from './pricing.controller.js';

export const quoteRouter = Router({ mergeParams: true });
quoteRouter.use(authenticate);
quoteRouter.post('/', requirePermission('rate.read'), quoteHandler);

export const availabilityRouter = Router({ mergeParams: true });
availabilityRouter.use(authenticate);
availabilityRouter.get('/', requirePermission('reservation.read'), availabilityHandler);
