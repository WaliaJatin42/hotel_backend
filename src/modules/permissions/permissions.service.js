import { query, tx } from '../../database/db.js';
import { invalidateAllPermissions } from '../../common/permissions.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';

function mapUniqueError(err) {
  if (err?.code === '23505') {
    throw new AppError(409, 'Permission group key or name already exists');
  }
  throw err;
}

async function fetchGroupWithPermissions(executor, groupId) {
  const { rows: groupRows } = await executor.query(
    `SELECT id, key, name, description
     FROM permission_groups
     WHERE id = $1`,
    [groupId]
  );

  const group = groupRows[0];
  if (!group) {
    return null;
  }

  const { rows: permRows } = await executor.query(
    `SELECT id, key, action, description
     FROM permissions
     WHERE group_id = $1
     ORDER BY action`,
    [groupId]
  );

  return { ...group, permissions: permRows };
}

export async function listPermissionGroups() {
  const { rows } = await query(
    `SELECT g.id, g.key, g.name, g.description,
            p.id AS permission_id, p.key AS permission_key,
            p.action AS permission_action, p.description AS permission_description
     FROM permission_groups g
     LEFT JOIN permissions p ON p.group_id = g.id
     ORDER BY g.key, p.action`
  );

  const groupsMap = new Map();
  for (const row of rows) {
    let group = groupsMap.get(row.id);
    if (!group) {
      group = {
        id: row.id,
        key: row.key,
        name: row.name,
        description: row.description,
        permissions: [],
      };
      groupsMap.set(row.id, group);
    }

    if (row.permission_id) {
      group.permissions.push({
        id: row.permission_id,
        key: row.permission_key,
        action: row.permission_action,
        description: row.permission_description,
      });
    }
  }

  return Array.from(groupsMap.values());
}

export async function createPermissionGroup(data, actorId, hotelId = null) {
  const uniqueActions = [...new Set(data.actions)];

  let created;
  try {
    created = await tx(async (client) => {
      const { rows: groupRows } = await client.query(
        `INSERT INTO permission_groups (key, name, description)
         VALUES ($1, $2, $3)
         RETURNING id, key, name, description`,
        [data.key, data.name, data.description ?? null]
      );
      const group = groupRows[0];

      const keys = uniqueActions.map((action) => `${group.key}.${action}`);
      const { rows: permissions } = await client.query(
        `INSERT INTO permissions (group_id, key, action)
         SELECT $1, k, a
         FROM unnest($2::text[], $3::text[]) AS t(k, a)
         RETURNING id, key, action, description`,
        [group.id, keys, uniqueActions]
      );

      return { ...group, permissions };
    });
  } catch (err) {
    mapUniqueError(err);
  }

  invalidateAllPermissions();
  await writeAuditLog({
    actorId,
    action: 'permission_group.create',
    entity: 'permission_group',
    entityId: created.id,
    hotelId,
    meta: { key: created.key, name: created.name, actions: uniqueActions },
  });
  return created;
}

export async function updatePermissionGroup(id, data, actorId, hotelId = null) {
  let result;
  try {
    result = await tx(async (client) => {
      const { rows: existingRows } = await client.query(
        `SELECT id, key, name, description
         FROM permission_groups
         WHERE id = $1
         FOR UPDATE`,
        [id]
      );

      const existing = existingRows[0];
      if (!existing) {
        throw new AppError(404, 'Permission group not found');
      }

      if (data.name !== undefined || data.description !== undefined) {
        const nextName = data.name !== undefined ? data.name : existing.name;
        const nextDescription =
          data.description !== undefined ? data.description : existing.description;

        await client.query(
          `UPDATE permission_groups
           SET name = $2, description = $3
           WHERE id = $1`,
          [id, nextName, nextDescription]
        );
      }

      const removeActions = data.removeActions ? [...new Set(data.removeActions)] : [];
      if (removeActions.length > 0) {
        await client.query(
          `DELETE FROM permissions
           WHERE group_id = $1 AND action = ANY($2::text[])`,
          [id, removeActions]
        );
      }

      const addActions = data.addActions ? [...new Set(data.addActions)] : [];
      if (addActions.length > 0) {
        const keys = addActions.map((action) => `${existing.key}.${action}`);
        await client.query(
          `INSERT INTO permissions (group_id, key, action)
           SELECT $1, k, a
           FROM unnest($2::text[], $3::text[]) AS t(k, a)
           ON CONFLICT (key) DO NOTHING`,
          [id, keys, addActions]
        );
      }

      const groupWithPermissions = await fetchGroupWithPermissions(client, id);
      return { groupWithPermissions, key: existing.key, addActions, removeActions };
    });
  } catch (err) {
    mapUniqueError(err);
  }

  invalidateAllPermissions();
  await writeAuditLog({
    actorId,
    action: 'permission_group.update',
    entity: 'permission_group',
    entityId: id,
    hotelId,
    meta: {
      key: result.key,
      name: data.name,
      description: data.description,
      addActions: result.addActions,
      removeActions: result.removeActions,
    },
  });
  return result.groupWithPermissions;
}

export async function deletePermissionGroup(id, actorId, hotelId = null) {
  const deleted = await tx(async (client) => {
    const { rows } = await client.query(
      `DELETE FROM permission_groups
       WHERE id = $1
       RETURNING id, key, name`,
      [id]
    );

    const row = rows[0];
    if (!row) {
      throw new AppError(404, 'Permission group not found');
    }

    return row;
  });

  invalidateAllPermissions();
  await writeAuditLog({
    actorId,
    action: 'permission_group.delete',
    entity: 'permission_group',
    entityId: deleted.id,
    hotelId,
    meta: { key: deleted.key, name: deleted.name },
  });
}
