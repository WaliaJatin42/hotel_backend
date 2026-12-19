import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requirePermission } from '../../common/permissions.js';
import { listTiersHandler, replaceTiersHandler } from './loyalty.controller.js';

export const loyaltyTiersRouter = Router();
loyaltyTiersRouter.use(authenticate);
loyaltyTiersRouter.get('/', requirePermission('loyalty.read'), listTiersHandler);
loyaltyTiersRouter.put('/', requirePermission('loyalty.adjust'), replaceTiersHandler);
