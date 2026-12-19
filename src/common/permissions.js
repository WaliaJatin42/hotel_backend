import { LRUCache } from 'lru-cache';
import { query } from '../database/db.js';
import { AppError } from './errors.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function getRequestHotelId(req) {
  const raw = req.params.hotelId || req.headers['x-hotel-id'];
  if (raw === undefined || raw === '') {
    return null;
  }
  if (typeof raw !== 'string' || !UUID_REGEX.test(raw)) {
    throw new AppError(400, 'Invalid hotel id');
  }
  return raw;
}

const permissionsCache = new LRUCache({
  max: 10_000,
  ttl: 60_000,
});

export async function loadUserPermissions(userId) {
  const cached = permissionsCache.get(userId);
  if (cached) {
    return cached;
  }

  const { rows } = await query(
    `SELECT ur.hotel_id, p.key
     FROM user_roles ur
     JOIN role_permissions rp ON rp.role_id = ur.role_id
     JOIN permissions p ON p.id = rp.permission_id
     WHERE ur.user_id = $1`,
    [userId]
  );

  const permissions = {
    global: new Set(),
    byHotel: new Map(),
  };

  for (const row of rows) {
    if (row.hotel_id === null) {
      permissions.global.add(row.key);
    } else {
      let hotelSet = permissions.byHotel.get(row.hotel_id);
      if (!hotelSet) {
        hotelSet = new Set();
        permissions.byHotel.set(row.hotel_id, hotelSet);
      }
      hotelSet.add(row.key);
    }
  }

  permissionsCache.set(userId, permissions);
  return permissions;
}

export function invalidateUserPermissions(userId) {
  permissionsCache.delete(userId);
}

export function invalidateAllPermissions() {
  permissionsCache.clear();
}

export function requirePermission(...keys) {
  return async (req, res, next) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: 'Unauthorized' });
      }

      if (req.user.isSuperAdmin) {
        return next();
      }

      const hotelId = getRequestHotelId(req);

      const permissions = await loadUserPermissions(req.user.id);
      const hotelPerms = hotelId ? permissions.byHotel.get(hotelId) : undefined;

      const allowed = keys.every(
        (key) => permissions.global.has(key) || hotelPerms?.has(key)
      );

      if (!allowed) {
        return res.status(403).json({ error: 'Forbidden' });
      }

      return next();
    } catch (err) {
      return next(err);
    }
  };
}

export function requireGlobalPermission(...keys) {
  return async (req, res, next) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: 'Unauthorized' });
      }

      if (req.user.isSuperAdmin) {
        return next();
      }

      const permissions = await loadUserPermissions(req.user.id);
      const allowed = keys.every((key) => permissions.global.has(key));

      if (!allowed) {
        return res.status(403).json({ error: 'Forbidden' });
      }

      return next();
    } catch (err) {
      return next(err);
    }
  };
}
