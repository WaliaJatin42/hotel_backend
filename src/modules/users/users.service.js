import argon2 from 'argon2';
import { query, tx } from '../../database/db.js';
import {
  invalidateUserPermissions,
  loadUserPermissions,
} from '../../common/permissions.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';

const PAGE_SIZE = 50;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function mapUniqueError(err) {
  if (err?.code === '23505') {
    throw new AppError(409, 'Email already exists');
  }
  throw err;
}

function encodeCursor(createdAtText, id) {
  return Buffer.from(JSON.stringify({ createdAt: createdAtText, id })).toString('base64url');
}

function decodeCursor(cursor) {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      !parsed ||
      typeof parsed.createdAt !== 'string' ||
      typeof parsed.id !== 'string' ||
      !UUID_REGEX.test(parsed.id) ||
      Number.isNaN(Date.parse(parsed.createdAt))
    ) {
      throw new Error('Invalid cursor shape');
    }
    return { createdAt: parsed.createdAt, id: parsed.id };
  } catch {
    throw new AppError(400, 'Invalid cursor');
  }
}

function escapeLike(value) {
  return value.replace(/[%_\\]/g, '\\$&');
}

async function fetchUserRoles(executor, userId) {
  const { rows } = await executor.query(
    `SELECT ur.role_id, r.name AS role_name, ur.hotel_id
     FROM user_roles ur
     JOIN roles r ON r.id = ur.role_id
     WHERE ur.user_id = $1
     ORDER BY r.name, ur.hotel_id NULLS FIRST`,
    [userId]
  );
  return rows;
}

export async function listUsers({ cursor, search } = {}) {
  const conditions = ['deleted_at IS NULL'];
  const params = [];

  if (cursor) {
    const decoded = decodeCursor(cursor);
    params.push(decoded.createdAt, decoded.id);
    // Use text timestamp comparison to preserve microsecond precision in cursors.
    conditions.push(`(created_at, id) > ($${params.length - 1}::timestamptz, $${params.length}::uuid)`);
  }

  if (search) {
    params.push(`%${escapeLike(search)}%`);
    const idx = params.length;
    conditions.push(`(name ILIKE $${idx} ESCAPE '\\' OR email ILIKE $${idx} ESCAPE '\\')`);
  }

  params.push(PAGE_SIZE + 1);
  const limitIdx = params.length;

  const { rows } = await query(
    `SELECT id, email, name, is_super_admin, is_active,
            last_login_at, created_at, updated_at,
            created_at::text AS _cursor_ts
     FROM users
     WHERE ${conditions.join(' AND ')}
     ORDER BY created_at ASC, id ASC
     LIMIT $${limitIdx}`,
    params
  );

  const hasMore = rows.length > PAGE_SIZE;
  const pageRows = hasMore ? rows.slice(0, PAGE_SIZE) : rows;
  const lastRow = pageRows[pageRows.length - 1];

  const data = pageRows.map(({ _cursor_ts, ...user }) => user);
  const nextCursor = hasMore && lastRow ? encodeCursor(lastRow._cursor_ts, lastRow.id) : null;

  return { data, nextCursor };
}

export async function getUserById(id) {
  const { rows } = await query(
    `SELECT id, email, name, is_super_admin, is_active,
            last_login_at, created_at, updated_at
     FROM users
     WHERE id = $1 AND deleted_at IS NULL`,
    [id]
  );

  const user = rows[0];
  if (!user) {
    throw new AppError(404, 'User not found');
  }

  const roles = await fetchUserRoles({ query }, id);
  return { ...user, roles };
}

export async function createUser(data, actor, hotelId = null) {
  const passwordHash = await argon2.hash(data.password);

  let user;
  try {
    user = await tx(async (client) => {
      const { rows } = await client.query(
        `INSERT INTO users (email, password_hash, name, is_active)
         VALUES ($1, $2, $3, $4)
         RETURNING id, email, name, is_super_admin, is_active,
                   last_login_at, created_at, updated_at`,
        [data.email, passwordHash, data.name, data.isActive ?? true]
      );
      return rows[0];
    });
  } catch (err) {
    mapUniqueError(err);
  }

  await writeAuditLog({
    actorId: actor.id,
    action: 'user.create',
    entity: 'user',
    entityId: user.id,
    hotelId,
    meta: { email: user.email, name: user.name, is_active: user.is_active },
  });

  return user;
}

export async function updateUser(id, data, actor, hotelId = null) {
  const passwordHash = data.password !== undefined ? await argon2.hash(data.password) : null;

  let updated;
  try {
    updated = await tx(async (client) => {
      const { rows: existingRows } = await client.query(
        `SELECT id, email, name, is_super_admin, is_active
         FROM users
         WHERE id = $1 AND deleted_at IS NULL
         FOR UPDATE`,
        [id]
      );

      const existing = existingRows[0];
      if (!existing) {
        throw new AppError(404, 'User not found');
      }

      if (existing.is_super_admin && !actor.isSuperAdmin) {
        throw new AppError(403, 'Only a super-admin can edit a super-admin');
      }

      const nextEmail = data.email !== undefined ? data.email : existing.email;
      const nextName = data.name !== undefined ? data.name : existing.name;
      const nextIsActive = data.isActive !== undefined ? data.isActive : existing.is_active;

      const { rows: updatedRows } = await client.query(
        `UPDATE users
         SET email = $2,
             name = $3,
             is_active = $4,
             password_hash = COALESCE($5, password_hash),
             updated_at = NOW()
         WHERE id = $1
         RETURNING id, email, name, is_super_admin, is_active,
                   last_login_at, created_at, updated_at`,
        [id, nextEmail, nextName, nextIsActive, passwordHash]
      );

      return updatedRows[0];
    });
  } catch (err) {
    mapUniqueError(err);
  }

  await writeAuditLog({
    actorId: actor.id,
    action: 'user.update',
    entity: 'user',
    entityId: id,
    hotelId,
    meta: {
      email: data.email,
      name: data.name,
      is_active: data.isActive,
      passwordChanged: passwordHash !== null,
    },
  });

  return updated;
}

export async function deleteUser(id, actor, hotelId = null) {
  const deleted = await tx(async (client) => {
    const { rows: existingRows } = await client.query(
      `SELECT id, email, is_super_admin
       FROM users
       WHERE id = $1 AND deleted_at IS NULL
       FOR UPDATE`,
      [id]
    );

    const existing = existingRows[0];
    if (!existing) {
      throw new AppError(404, 'User not found');
    }

    if (existing.is_super_admin && !actor.isSuperAdmin) {
      throw new AppError(403, 'Only a super-admin can delete a super-admin');
    }

    await client.query(
      `UPDATE users
       SET deleted_at = NOW(), is_active = FALSE, updated_at = NOW()
       WHERE id = $1`,
      [id]
    );

    await client.query(
      `UPDATE refresh_tokens
       SET revoked_at = NOW()
       WHERE user_id = $1 AND revoked_at IS NULL`,
      [id]
    );

    return existing;
  });

  invalidateUserPermissions(id);
  await writeAuditLog({
    actorId: actor.id,
    action: 'user.delete',
    entity: 'user',
    entityId: id,
    hotelId,
    meta: { email: deleted.email },
  });
}

export async function assignUserRoles(id, assignments, actor, auditHotelId = null) {
  const dedupedMap = new Map();
  for (const item of assignments) {
    const hotelId = item.hotelId ?? null;
    const key = `${item.roleId}:${hotelId ?? 'GLOBAL'}`;
    dedupedMap.set(key, { roleId: item.roleId, hotelId });
  }
  const deduped = Array.from(dedupedMap.values());

  const savedRoles = await tx(async (client) => {
    const { rows: targetRows } = await client.query(
      `SELECT id, is_super_admin
       FROM users
       WHERE id = $1 AND deleted_at IS NULL
       FOR UPDATE`,
      [id]
    );

    const target = targetRows[0];
    if (!target) {
      throw new AppError(404, 'User not found');
    }

    if (target.is_super_admin && !actor.isSuperAdmin) {
      throw new AppError(403, 'Only a super-admin can edit a super-admin');
    }

    const roleIds = [...new Set(deduped.map((item) => item.roleId))];
    if (roleIds.length > 0) {
      const { rows: roleRows } = await client.query(
        `SELECT id FROM roles WHERE id = ANY($1::uuid[])`,
        [roleIds]
      );
      const foundRoleIds = new Set(roleRows.map((row) => row.id));
      const missingRoleIds = roleIds.filter((roleId) => !foundRoleIds.has(roleId));
      if (missingRoleIds.length > 0) {
        throw new AppError(400, `Unknown role id(s): ${missingRoleIds.join(', ')}`);
      }
    }

    const hotelIds = [...new Set(deduped.map((item) => item.hotelId).filter(Boolean))];
    if (hotelIds.length > 0) {
      const { rows: hotelRows } = await client.query(
        `SELECT id FROM hotels WHERE id = ANY($1::uuid[])`,
        [hotelIds]
      );
      const foundHotelIds = new Set(hotelRows.map((row) => row.id));
      const missingHotelIds = hotelIds.filter((hotelId) => !foundHotelIds.has(hotelId));
      if (missingHotelIds.length > 0) {
        throw new AppError(400, `Unknown hotel id(s): ${missingHotelIds.join(', ')}`);
      }
    }

    if (!actor.isSuperAdmin && roleIds.length > 0) {
      const { rows: rpRows } = await client.query(
        `SELECT rp.role_id, p.key
         FROM role_permissions rp
         JOIN permissions p ON p.id = rp.permission_id
         WHERE rp.role_id = ANY($1::uuid[])`,
        [roleIds]
      );

      const permsByRole = new Map();
      for (const row of rpRows) {
        let keys = permsByRole.get(row.role_id);
        if (!keys) {
          keys = [];
          permsByRole.set(row.role_id, keys);
        }
        keys.push(row.key);
      }

      const actorPermissions = await loadUserPermissions(actor.id);
      const forbidden = new Set();

      for (const assignment of deduped) {
        const requiredKeys = permsByRole.get(assignment.roleId) ?? [];
        // Global assignment requires holding every permission globally.
        const hotelPerms = assignment.hotelId
          ? actorPermissions.byHotel.get(assignment.hotelId)
          : undefined;

        for (const key of requiredKeys) {
          if (!actorPermissions.global.has(key) && !hotelPerms?.has(key)) {
            forbidden.add(key);
          }
        }
      }

      if (forbidden.size > 0) {
        throw new AppError(
          403,
          `Cannot assign roles containing permissions you do not hold: ${Array.from(forbidden).join(', ')}`
        );
      }
    }

    await client.query(`DELETE FROM user_roles WHERE user_id = $1`, [id]);

    if (deduped.length > 0) {
      const assignRoleIds = deduped.map((item) => item.roleId);
      const assignHotelIds = deduped.map((item) => item.hotelId);
      await client.query(
        `INSERT INTO user_roles (user_id, role_id, hotel_id)
         SELECT $1, r_id, h_id
         FROM unnest($2::uuid[], $3::uuid[]) AS t(r_id, h_id)`,
        [id, assignRoleIds, assignHotelIds]
      );
    }

    const roles = await fetchUserRoles(client, id);
    return roles;
  });

  invalidateUserPermissions(id);
  await writeAuditLog({
    actorId: actor.id,
    action: 'user.assign_roles',
    entity: 'user',
    entityId: id,
    hotelId: auditHotelId,
    meta: { assignments: deduped },
  });
  return savedRoles;
}
