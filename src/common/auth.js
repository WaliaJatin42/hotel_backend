import 'dotenv/config';
import jwt from 'jsonwebtoken';
import { query } from '../database/db.js';

export function signAccessToken(userId, isSuperAdmin = false) {
  return jwt.sign(
    { sub: userId, isSuperAdmin: Boolean(isSuperAdmin) },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: process.env.ACCESS_TOKEN_TTL || '15m' }
  );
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

  if (!payload || typeof payload !== 'object' || !payload.sub) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const isSuperAdmin = Boolean(payload.isSuperAdmin);

  if (isSuperAdmin) {
    try {
      const { rowCount } = await query(
        `SELECT 1
         FROM users
         WHERE id = $1
           AND deleted_at IS NULL
           AND is_active = TRUE
           AND is_super_admin = TRUE`,
        [payload.sub]
      );

      if (rowCount === 0) {
        return res.status(401).json({ error: 'Unauthorized' });
      }
    } catch (err) {
      return next(err);
    }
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
