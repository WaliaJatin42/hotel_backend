import { Router } from 'express';
import { authenticate } from '../../common/auth.js';
import { requireGlobalPermission, requirePermission } from '../../common/permissions.js';
import * as ctrl from './approvals.controller.js';

export const approvalsRouter = Router();
approvalsRouter.use(authenticate);
approvalsRouter.get('/inbox', requireGlobalPermission('approval.decide'), ctrl.listInboxHandler);
approvalsRouter.get('/mine', ctrl.listMineHandler);
approvalsRouter.get('/:id', ctrl.getApprovalHandler);
approvalsRouter.post('/:id/decision', requireGlobalPermission('approval.decide'), ctrl.decideApprovalHandler);
approvalsRouter.post('/:id/cancel', ctrl.cancelApprovalHandler);

export const hotelApprovalsRouter = Router({ mergeParams: true });
hotelApprovalsRouter.use(authenticate);
hotelApprovalsRouter.get('/', requirePermission('approval.read_all'), ctrl.listHotelApprovalsHandler);

export const approvalPoliciesRouter = Router();
approvalPoliciesRouter.use(authenticate);
approvalPoliciesRouter.get('/', requireGlobalPermission('approval.manage_policy'), ctrl.listPoliciesHandler);
approvalPoliciesRouter.post('/', requireGlobalPermission('approval.manage_policy'), ctrl.createPolicyHandler);
approvalPoliciesRouter.patch('/:id', requireGlobalPermission('approval.manage_policy'), ctrl.updatePolicyHandler);
approvalPoliciesRouter.delete('/:id', requireGlobalPermission('approval.manage_policy'), ctrl.deletePolicyHandler);
