import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import {
  bulkUpdateDailyRatesHandler,
  createSeasonHandler,
  generateDailyRatesHandler,
  listDailyRatesHandler,
  listSeasonsHandler,
  replaceSeasonRatesHandler,
} from './rates.controller.js';

export const seasonsRouter = Router({ mergeParams: true });
seasonsRouter.use(authenticate);
seasonsRouter.get('/', requirePermission('rate.read'), listSeasonsHandler);
seasonsRouter.post('/', requirePermission('rate.edit'), createSeasonHandler);
seasonsRouter.put('/:id/rates', requirePermission('rate.edit'), replaceSeasonRatesHandler);

export const dailyRatesRouter = Router({ mergeParams: true });
dailyRatesRouter.use(authenticate);
dailyRatesRouter.get('/', requirePermission('rate.read'), listDailyRatesHandler);
dailyRatesRouter.post('/generate', requirePermission('rate.edit'), generateDailyRatesHandler);
dailyRatesRouter.patch('/', requirePermission('rate.edit'), bulkUpdateDailyRatesHandler);
