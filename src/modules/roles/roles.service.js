import { query, tx } from '../../database/db.js';
import {
  invalidateAllPermissions,
  loadUserPermissions,
} from '../../common/permissions.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';

function mapUniqueError(err) {
  if (err?.code === '23505') {
    throw new AppError(409, 'Role name already exists');
  }
  throw err;
}

async function resolvePermissions(client, entries) {
  if (entries.length === 0) {
    return [];
  }

  const groupKeys = [
    ...new Set(
      entries
        .filter((entry) => entry.endsWith('.*'))
        .map((entry) => entry.slice(0, -2))
    ),
  ];
  const exactKeys = [
    ...new Set(entries.filter((entry) => !entry.endsWith('.*'))),
  ];

  const resolvedMap = new Map();

  if (groupKeys.length > 0) {
    const { rows } = await client.query(
      `SELECT g.key AS group_key, p.id, p.key
       FROM permission_groups g
       JOIN permissions p ON p.group_id = g.id
       WHERE g.key = ANY($1::text[])`,
      [groupKeys]
    );

    const foundGroups = new Set();
    for (const row of rows) {
      foundGroups.add(row.group_key);
      resolvedMap.set(row.id, { id: row.id, key: row.key });
    }

    const missingGroups = groupKeys.filter((groupKey) => !foundGroups.has(groupKey));
    if (missingGroups.length > 0) {
      throw new AppError(
        400,
        `Unknown permission group(s): ${missingGroups.map((g) => `${g}.*`).join(', ')}`
      );
    }
  }

  if (exactKeys.length > 0) {
    const { rows } = await client.query(
      `SELECT id, key
       FROM permissions
       WHERE key = ANY($1::text[])`,
      [exactKeys]
    );

    const foundKeys = new Set();
    for (const row of rows) {
      foundKeys.add(row.key);
      resolvedMap.set(row.id, { id: row.id, key: row.key });
    }

    const missingKeys = exactKeys.filter((key) => !foundKeys.has(key));
    if (missingKeys.length > 0) {
      throw new AppError(400, `Unknown permission key(s): ${missingKeys.join(', ')}`);
    }
  }

  return Array.from(resolvedMap.values());
}

async function assertCanGrantPermissions(actor, permissionKeys, hotelId) {
  if (actor.isSuperAdmin || permissionKeys.length === 0) {
    return;
  }

  const actorPermissions = await loadUserPermissions(actor.id);
  const hotelPerms = hotelId ? actorPermissions.byHotel.get(hotelId) : undefined;

  const forbidden = permissionKeys.filter(
    (key) => !actorPermissions.global.has(key) && !hotelPerms?.has(key)
  );

  if (forbidden.length > 0) {
    throw new AppError(
      403,
      `Cannot grant permissions you do not hold: ${forbidden.join(', ')}`
    );
  }
}

async function replaceRolePermissionRows(client, roleId, permissionIds) {
  await client.query(`DELETE FROM role_permissions WHERE role_id = $1`, [roleId]);

  if (permissionIds.length > 0) {
    await client.query(
      `INSERT INTO role_permissions (role_id, permission_id)
       SELECT $1, unnest($2::uuid[])`,
      [roleId, permissionIds]
    );
  }
}

async function fetchRoleWithPermissions(executor, roleId) {
  const { rows: roleRows } = await executor.query(
    `SELECT id, name, description, is_system, created_by, created_at
     FROM roles
     WHERE id = $1`,
    [roleId]
  );

  const role = roleRows[0];
  if (!role) {
    return null;
  }

  const { rows: permRows } = await executor.query(
    `SELECT p.id, p.key, p.action, p.group_id
     FROM role_permissions rp
     JOIN permissions p ON p.id = rp.permission_id
     WHERE rp.role_id = $1
     ORDER BY p.key`,
    [roleId]
  );

  return { ...role, permissions: permRows };
}

export async function listRoles() {
  const { rows } = await query(
    `SELECT r.id, r.name, r.description, r.is_system, r.created_by, r.created_at,
            p.id AS permission_id, p.key AS permission_key,
            p.action AS permission_action, p.group_id AS permission_group_id
     FROM roles r
     LEFT JOIN role_permissions rp ON rp.role_id = r.id
     LEFT JOIN permissions p ON p.id = rp.permission_id
     ORDER BY r.name, p.key`
  );

  const rolesMap = new Map();
  for (const row of rows) {
    let role = rolesMap.get(row.id);
    if (!role) {
      role = {
        id: row.id,
        name: row.name,
        description: row.description,
        is_system: row.is_system,
        created_by: row.created_by,
        created_at: row.created_at,
        permissions: [],
      };
      rolesMap.set(row.id, role);
    }

    if (row.permission_id) {
      role.permissions.push({
        id: row.permission_id,
        key: row.permission_key,
        action: row.permission_action,
        group_id: row.permission_group_id,
      });
    }
  }

  return Array.from(rolesMap.values());
}

export async function getRoleById(id) {
  const role = await fetchRoleWithPermissions({ query }, id);
  if (!role) {
    throw new AppError(404, 'Role not found');
  }
  return role;
}

export async function createRole(data, actor, hotelId = null) {
  let created;
  try {
    created = await tx(async (client) => {
      const resolved = await resolvePermissions(client, data.permissions);
      await assertCanGrantPermissions(
        actor,
        resolved.map((p) => p.key),
        hotelId
      );

      const { rows } = await client.query(
        `INSERT INTO roles (name, description, is_system, created_by)
         VALUES ($1, $2, FALSE, $3)
         RETURNING id, name, description, is_system, created_by, created_at`,
        [data.name, data.description ?? null, actor.id]
      );
      const role = rows[0];

      await replaceRolePermissionRows(
        client,
        role.id,
        resolved.map((p) => p.id)
      );

      const fullRole = await fetchRoleWithPermissions(client, role.id);
      return { fullRole, resolvedKeys: resolved.map((p) => p.key) };
    });
  } catch (err) {
    mapUniqueError(err);
  }

  invalidateAllPermissions();
  await writeAuditLog({
    actorId: actor.id,
    action: 'role.create',
    entity: 'role',
    entityId: created.fullRole.id,
    hotelId,
    meta: {
      name: created.fullRole.name,
      description: created.fullRole.description,
      permissions: created.resolvedKeys,
    },
  });
  return created.fullRole;
}

export async function updateRole(id, data, actor, hotelId = null) {
  let result;
  try {
    result = await tx(async (client) => {
      const { rows: existingRows } = await client.query(
        `SELECT id, name, description, is_system
         FROM roles
         WHERE id = $1
         FOR UPDATE`,
        [id]
      );

      const existing = existingRows[0];
      if (!existing) {
        throw new AppError(404, 'Role not found');
      }

      if (existing.is_system && data.name !== undefined && data.name !== existing.name) {
        throw new AppError(403, 'System roles cannot be renamed');
      }

      let resolvedKeys;
      if (data.permissions !== undefined) {
        const resolved = await resolvePermissions(client, data.permissions);
        resolvedKeys = resolved.map((p) => p.key);
        await assertCanGrantPermissions(actor, resolvedKeys, hotelId);
        await replaceRolePermissionRows(
          client,
          id,
          resolved.map((p) => p.id)
        );
      }

      if (data.name !== undefined || data.description !== undefined) {
        const nextName = data.name !== undefined ? data.name : existing.name;
        const nextDescription =
          data.description !== undefined ? data.description : existing.description;

        await client.query(
          `UPDATE roles
           SET name = $2, description = $3
           WHERE id = $1`,
          [id, nextName, nextDescription]
        );
      }

      const fullRole = await fetchRoleWithPermissions(client, id);
      return { fullRole, resolvedKeys };
    });
  } catch (err) {
    mapUniqueError(err);
  }

  invalidateAllPermissions();
  await writeAuditLog({
    actorId: actor.id,
    action: 'role.update',
    entity: 'role',
    entityId: id,
    hotelId,
    meta: {
      name: data.name,
      description: data.description,
      permissions: result.resolvedKeys,
    },
  });
  return result.fullRole;
}

export async function replaceRolePermissions(id, permissions, actor, hotelId = null) {
  const result = await tx(async (client) => {
    const { rows: existingRows } = await client.query(
      `SELECT id, name
       FROM roles
       WHERE id = $1
       FOR UPDATE`,
      [id]
    );

    const existing = existingRows[0];
    if (!existing) {
      throw new AppError(404, 'Role not found');
    }

    const resolved = await resolvePermissions(client, permissions);
    const resolvedKeys = resolved.map((p) => p.key);
    await assertCanGrantPermissions(actor, resolvedKeys, hotelId);

    await replaceRolePermissionRows(
      client,
      id,
      resolved.map((p) => p.id)
    );

    const fullRole = await fetchRoleWithPermissions(client, id);
    return { fullRole, name: existing.name, resolvedKeys };
  });

  invalidateAllPermissions();
  await writeAuditLog({
    actorId: actor.id,
    action: 'role.replace_permissions',
    entity: 'role',
    entityId: id,
    hotelId,
    meta: { name: result.name, permissions: result.resolvedKeys },
  });
  return result.fullRole;
}

export async function deleteRole(id, actor, hotelId = null) {
  const deleted = await tx(async (client) => {
    const { rows: existingRows } = await client.query(
      `SELECT id, name, is_system
       FROM roles
       WHERE id = $1
       FOR UPDATE`,
      [id]
    );

    const existing = existingRows[0];
    if (!existing) {
      throw new AppError(404, 'Role not found');
    }

    if (existing.is_system) {
      throw new AppError(403, 'System roles cannot be deleted');
    }

    await client.query(`DELETE FROM roles WHERE id = $1`, [id]);
    return existing;
  });

  invalidateAllPermissions();
  await writeAuditLog({
    actorId: actor.id,
    action: 'role.delete',
    entity: 'role',
    entityId: id,
    hotelId,
    meta: { name: deleted.name },
  });
}
