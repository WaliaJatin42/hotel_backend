import { parseOrThrow } from '../../common/validation.js';
import { getRefreshTokenDays } from '../auth/auth.service.js';
import {
  acceptInviteSchema,
  changePasswordSchema,
  forgotPasswordSchema,
  idParamSchema,
  loginEventsQuerySchema,
  mfaCodeSchema,
  mfaVerifySchema,
  resetPasswordSchema,
} from './security.schema.js';
import * as svc from './security.service.js';

export async function forgotPasswordHandler(req, res) {
  const { email } = parseOrThrow(forgotPasswordSchema, req.body);
  res.json(await svc.forgotPassword(email));
}
export async function resetPasswordHandler(req, res) {
  const { token, new_password } = parseOrThrow(resetPasswordSchema, req.body);
  res.json(await svc.resetPassword(token, new_password));
}
export async function acceptInviteHandler(req, res) {
  const { token, password } = parseOrThrow(acceptInviteSchema, req.body);
  res.json(await svc.acceptInvite(token, password));
}
export async function mfaVerifyHandler(req, res) {
  const { mfa_token, code } = parseOrThrow(mfaVerifySchema, req.body);
  const out = await svc.verifyMfaLogin(mfa_token, code, {
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'] || null,
  });
  res.cookie('refreshToken', out.refreshToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/auth',
    maxAge: getRefreshTokenDays() * 86400_000,
  });
  res.json({ accessToken: out.accessToken, user: out.user, ...(out.warning ? { warning: out.warning } : {}) });
}
export async function setupMfaHandler(req, res) {
  res.json({ data: await svc.setupMfa(req.user.id) });
}
export async function confirmMfaHandler(req, res) {
  const { code } = parseOrThrow(mfaCodeSchema, req.body);
  res.json({ data: await svc.confirmMfa(req.user.id, code) });
}
export async function disableMfaHandler(req, res) {
  const { code } = parseOrThrow(mfaCodeSchema, req.body);
  res.json({ data: await svc.disableMfa(req.user.id, code) });
}
export async function changePasswordHandler(req, res) {
  const { current_password, new_password } = parseOrThrow(changePasswordSchema, req.body);
  res.json({ data: await svc.changePassword(req.user.id, current_password, new_password) });
}
export async function listMySessionsHandler(req, res) {
  res.json({ data: await svc.listMySessions(req.user.id) });
}
export async function revokeMySessionHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  await svc.revokeMySession(req.user.id, id);
  res.status(204).send();
}
export async function forceLogoutHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  res.json({ data: await svc.forceLogoutUser(id, req.user) });
}
export async function resetMfaHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  res.json({ data: await svc.adminResetMfa(id, req.user) });
}
export async function sendResetLinkHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  res.json({ data: await svc.adminSendResetLink(id, req.user) });
}
export async function listLoginEventsHandler(req, res) {
  const q = parseOrThrow(loginEventsQuerySchema, req.query);
  res.json({ data: await svc.listLoginEvents(q) });
}
