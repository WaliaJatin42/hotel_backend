import { parseOrThrow } from '../../common/validation.js';
import {
  adjustPointsSchema,
  guestIdParamSchema,
  redeemPointsSchema,
  replaceTiersSchema,
} from './loyalty.schema.js';
import {
  adjustPoints,
  getGuestLoyalty,
  listTiers,
  redeemPoints,
  replaceTiers,
} from './loyalty.service.js';

export async function listTiersHandler(_req, res) {
  return res.json({ data: await listTiers() });
}

export async function replaceTiersHandler(req, res) {
  const { tiers } = parseOrThrow(replaceTiersSchema, req.body);
  return res.json({ data: await replaceTiers(tiers, req.user) });
}

export async function getGuestLoyaltyHandler(req, res) {
  const { id } = parseOrThrow(guestIdParamSchema, req.params);
  return res.json({ data: await getGuestLoyalty(id, req.user) });
}

export async function redeemLoyaltyHandler(req, res) {
  const { id } = parseOrThrow(guestIdParamSchema, req.params);
  const body = parseOrThrow(redeemPointsSchema, req.body);
  return res.json({ data: await redeemPoints(id, body, req.user) });
}

export async function adjustLoyaltyHandler(req, res) {
  const { id } = parseOrThrow(guestIdParamSchema, req.params);
  const body = parseOrThrow(adjustPointsSchema, req.body);
  return res.json({ data: await adjustPoints(id, body, req.user) });
}
