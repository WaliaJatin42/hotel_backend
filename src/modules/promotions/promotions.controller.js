import { parseOrThrow } from '../../common/validation.js';
import {
  createPackageSchema,
  createPromotionSchema,
  hotelIdParamSchema,
  idParamSchema,
  updatePackageSchema,
  updatePromotionSchema,
} from './promotions.schema.js';
import {
  createPackage,
  createPromotion,
  deletePackage,
  deletePromotion,
  listPackages,
  listPromotions,
  updatePackage,
  updatePromotion,
} from './promotions.service.js';

export async function listPromotionsHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  return res.json({ data: await listPromotions(hotelId) });
}

export async function createPromotionHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createPromotionSchema, req.body);
  return res.status(201).json({ data: await createPromotion(hotelId, body, req.user) });
}

export async function updatePromotionHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(updatePromotionSchema, req.body);
  return res.json({ data: await updatePromotion(hotelId, id, body, req.user) });
}

export async function deletePromotionHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  await deletePromotion(hotelId, id, req.user);
  return res.status(204).send();
}

export async function listPackagesHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  return res.json({ data: await listPackages(hotelId) });
}

export async function createPackageHandler(req, res) {
  const { hotelId } = parseOrThrow(hotelIdParamSchema, req.params);
  const body = parseOrThrow(createPackageSchema, req.body);
  return res.status(201).json({ data: await createPackage(hotelId, body, req.user) });
}

export async function updatePackageHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  const body = parseOrThrow(updatePackageSchema, req.body);
  return res.json({ data: await updatePackage(hotelId, id, body, req.user) });
}

export async function deletePackageHandler(req, res) {
  const { hotelId, id } = parseOrThrow(idParamSchema, req.params);
  await deletePackage(hotelId, id, req.user);
  return res.status(204).send();
}
