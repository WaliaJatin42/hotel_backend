import { AppError } from '../../common/errors.js';
import { getRequestHotelId } from '../../common/permissions.js';
import {
  createGroupSchema,
  idParamSchema,
  updateGroupSchema,
} from './permissions.schema.js';
import {
  createPermissionGroup,
  deletePermissionGroup,
  listPermissionGroups,
  updatePermissionGroup,
} from './permissions.service.js';

function parseOrThrow(schema, value) {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const message = parsed.error.issues.map((issue) => issue.message).join(', ');
    throw new AppError(400, message);
  }
  return parsed.data;
}

export async function listHandler(_req, res) {
  const groups = await listPermissionGroups();
  return res.json({ data: groups });
}

export async function createHandler(req, res) {
  const data = parseOrThrow(createGroupSchema, req.body);
  const group = await createPermissionGroup(data, req.user.id, getRequestHotelId(req));
  return res.status(201).json({ data: group });
}

export async function updateHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  const data = parseOrThrow(updateGroupSchema, req.body);
  const group = await updatePermissionGroup(id, data, req.user.id, getRequestHotelId(req));
  return res.json({ data: group });
}

export async function deleteHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  await deletePermissionGroup(id, req.user.id, getRequestHotelId(req));
  return res.status(204).send();
}
