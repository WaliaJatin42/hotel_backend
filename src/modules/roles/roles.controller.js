import { AppError } from '../../common/errors.js';
import { getRequestHotelId } from '../../common/permissions.js';
import {
  createRoleSchema,
  idParamSchema,
  replacePermissionsSchema,
  updateRoleSchema,
} from './roles.schema.js';
import {
  createRole,
  deleteRole,
  getRoleById,
  listRoles,
  replaceRolePermissions,
  updateRole,
} from './roles.service.js';

function parseOrThrow(schema, value) {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const message = parsed.error.issues.map((issue) => issue.message).join(', ');
    throw new AppError(400, message);
  }
  return parsed.data;
}

export async function listHandler(_req, res) {
  const roles = await listRoles();
  return res.json({ data: roles });
}

export async function getHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  const role = await getRoleById(id);
  return res.json({ data: role });
}

export async function createHandler(req, res) {
  const data = parseOrThrow(createRoleSchema, req.body);
  const role = await createRole(data, req.user, getRequestHotelId(req));
  return res.status(201).json({ data: role });
}

export async function updateHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  const data = parseOrThrow(updateRoleSchema, req.body);
  const role = await updateRole(id, data, req.user, getRequestHotelId(req));
  return res.json({ data: role });
}

export async function replacePermissionsHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  const { permissions } = parseOrThrow(replacePermissionsSchema, req.body);
  const role = await replaceRolePermissions(id, permissions, req.user, getRequestHotelId(req));
  return res.json({ data: role });
}

export async function deleteHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  await deleteRole(id, req.user, getRequestHotelId(req));
  return res.status(204).send();
}
