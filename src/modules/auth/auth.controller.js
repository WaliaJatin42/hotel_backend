import { AppError } from '../../common/errors.js';
import { loginSchema } from './auth.schema.js';
import {
  getMe,
  getRefreshTokenDays,
  login,
  logout,
  refresh,
} from './auth.service.js';

const REFRESH_COOKIE_NAME = 'refreshToken';

function getCookieBaseOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/auth',
  };
}

function setRefreshCookie(res, token) {
  res.cookie(REFRESH_COOKIE_NAME, token, {
    ...getCookieBaseOptions(),
    maxAge: getRefreshTokenDays() * 24 * 60 * 60 * 1000,
  });
}

function clearRefreshCookie(res) {
  res.clearCookie(REFRESH_COOKIE_NAME, getCookieBaseOptions());
}

export async function loginHandler(req, res) {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    const message = parsed.error.issues.map((issue) => issue.message).join(', ');
    throw new AppError(400, message);
  }

  const deviceInfo = req.headers['user-agent'] || null;
  const result = await login(
    parsed.data.email,
    parsed.data.password,
    deviceInfo,
    req.ip
  );

  if (result.mfa_required) {
    return res.json({ mfa_required: true, mfa_token: result.mfa_token });
  }

  setRefreshCookie(res, result.refreshToken);
  return res.json({ accessToken: result.accessToken, user: result.user });
}

export async function refreshHandler(req, res) {
  const rawToken = req.cookies?.[REFRESH_COOKIE_NAME];
  const deviceInfo = req.headers['user-agent'] || null;

  try {
    const { accessToken, refreshToken } = await refresh(rawToken, deviceInfo);
    setRefreshCookie(res, refreshToken);
    return res.json({ accessToken });
  } catch (err) {
    clearRefreshCookie(res);
    throw err;
  }
}

export async function logoutHandler(req, res) {
  const rawToken = req.cookies?.[REFRESH_COOKIE_NAME];
  await logout(rawToken);
  clearRefreshCookie(res);
  return res.status(204).send();
}

export async function meHandler(req, res) {
  const data = await getMe(req.user.id);
  return res.json(data);
}
