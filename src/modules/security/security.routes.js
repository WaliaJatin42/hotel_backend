import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { authenticate } from '../../common/auth.js';
import { requireGlobalPermission } from '../../common/permissions.js';
import * as ctrl from './security.controller.js';

const strictLimit = rateLimit({
  windowMs: 15 * 60_000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
});

export const authSecurityRouter = Router();
authSecurityRouter.post('/forgot-password', strictLimit, ctrl.forgotPasswordHandler);
authSecurityRouter.post('/reset-password', strictLimit, ctrl.resetPasswordHandler);
authSecurityRouter.post('/accept-invite', strictLimit, ctrl.acceptInviteHandler);
authSecurityRouter.post('/mfa/verify', strictLimit, ctrl.mfaVerifyHandler);

export const meSecurityRouter = Router();
meSecurityRouter.use(authenticate);
meSecurityRouter.post('/mfa/setup', ctrl.setupMfaHandler);
meSecurityRouter.post('/mfa/confirm', ctrl.confirmMfaHandler);
meSecurityRouter.post('/mfa/disable', ctrl.disableMfaHandler);
meSecurityRouter.post('/change-password', ctrl.changePasswordHandler);
meSecurityRouter.get('/sessions', ctrl.listMySessionsHandler);
meSecurityRouter.delete('/sessions/:id', ctrl.revokeMySessionHandler);

export const userSecurityAdminRouter = Router();
userSecurityAdminRouter.use(authenticate);
userSecurityAdminRouter.post('/:id/force-logout', requireGlobalPermission('auth_security.force_logout'), ctrl.forceLogoutHandler);
userSecurityAdminRouter.post('/:id/reset-mfa', requireGlobalPermission('auth_security.reset_mfa'), ctrl.resetMfaHandler);
userSecurityAdminRouter.post('/:id/send-reset-link', requireGlobalPermission('auth_security.reset_password'), ctrl.sendResetLinkHandler);

export const securityAuditRouter = Router();
securityAuditRouter.use(authenticate);
securityAuditRouter.get('/login-events', requireGlobalPermission('auth_security.read'), ctrl.listLoginEventsHandler);
