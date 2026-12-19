import 'dotenv/config';
import jwt from 'jsonwebtoken';
import { query } from '../database/db.js';

export function signAccessToken(userId, isSuperAdmin = false, tokenVersion = 1) {
  return jwt.sign(
    { sub: userId, isSuperAdmin: Boolean(isSuperAdmin), tv: tokenVersion, typ: 'access' },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: process.env.ACCESS_TOKEN_TTL || '15m' }
  );
}

export function signMfaPendingToken(userId) {
  return jwt.sign(
    { sub: userId, typ: 'mfa_pending' },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '5m' }
  );
}

export function verifyMfaPendingToken(token) {
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
    if (!payload || typeof payload !== 'object' || payload.typ !== 'mfa_pending' || !payload.sub) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export async function authenticate(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const token = header.slice(7).trim();
  if (!token) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET, {
      algorithms: ['HS256'],
    });
  } catch {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  if (!payload || typeof payload !== 'object' || !payload.sub || payload.typ === 'mfa_pending') {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const isSuperAdmin = Boolean(payload.isSuperAdmin);

  try {
    const { rows } = await query(
      `SELECT is_active, is_super_admin, token_version
       FROM users
       WHERE id = $1
         AND deleted_at IS NULL`,
      [payload.sub]
    );

    const userRow = rows[0];
    if (!userRow || !userRow.is_active) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    if (isSuperAdmin && !userRow.is_super_admin) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    if (payload.tv !== undefined && Number(payload.tv) !== Number(userRow.token_version)) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
  } catch (err) {
    return next(err);
  }

  req.user = {
    id: payload.sub,
    isSuperAdmin,
  };
  return next();
}

export function requireSuperAdmin(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  if (!req.user.isSuperAdmin) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  return next();
}
