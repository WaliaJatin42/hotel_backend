import { AppError } from '../../common/errors.js';
import { getRequestHotelId } from '../../common/permissions.js';
import {
  assignRolesSchema,
  createUserSchema,
  idParamSchema,
  listUsersQuerySchema,
  updateUserSchema,
} from './users.schema.js';
import {
  assignUserRoles,
  createUser,
  deleteUser,
  getUserById,
  listUsers,
  updateUser,
} from './users.service.js';

function parseOrThrow(schema, value) {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const message = parsed.error.issues.map((issue) => issue.message).join(', ');
    throw new AppError(400, message);
  }
  return parsed.data;
}

export async function listHandler(req, res) {
  const params = parseOrThrow(listUsersQuerySchema, req.query);
  const result = await listUsers(params);
  return res.json(result);
}

export async function getHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  const user = await getUserById(id);
  return res.json({ data: user });
}

export async function createHandler(req, res) {
  const data = parseOrThrow(createUserSchema, req.body);
  const user = await createUser(data, req.user, getRequestHotelId(req));
  return res.status(201).json({ data: user });
}

export async function updateHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  const data = parseOrThrow(updateUserSchema, req.body);
  const user = await updateUser(id, data, req.user, getRequestHotelId(req));
  return res.json({ data: user });
}

export async function deleteHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  await deleteUser(id, req.user, getRequestHotelId(req));
  return res.status(204).send();
}

export async function assignRolesHandler(req, res) {
  const { id } = parseOrThrow(idParamSchema, req.params);
  const { assignments } = parseOrThrow(assignRolesSchema, req.body);
  const roles = await assignUserRoles(id, assignments, req.user, getRequestHotelId(req));
  return res.json({ data: roles });
}
