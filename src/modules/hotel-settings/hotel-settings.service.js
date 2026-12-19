import { query } from '../../database/db.js';
import { cache, invalidateHotelCache } from '../../common/cache.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';

async function ensureHotelExists(hotelId) {
  const { rowCount } = await query(
    `SELECT 1 FROM hotels WHERE id = $1 AND deleted_at IS NULL`,
    [hotelId]
  );
  if (rowCount === 0) {
    throw new AppError(404, 'Hotel not found');
  }
}

export async function getHotelSettings(hotelId) {
  const cacheKey = `hotel:${hotelId}:settings`;
  const cached = cache.get(cacheKey);
  if (cached) {
    return cached;
  }

  await ensureHotelExists(hotelId);

  const { rows } = await query(
    `SELECT hotel_id, settings, updated_at
     FROM hotel_settings
     WHERE hotel_id = $1`,
    [hotelId]
  );

  const result = rows[0] ?? { hotel_id: hotelId, settings: {}, updated_at: null };
  cache.set(cacheKey, result);
  return result;
}

export async function replaceHotelSettings(hotelId, settings, actor) {
  await ensureHotelExists(hotelId);

  const { rows } = await query(
    `INSERT INTO hotel_settings (hotel_id, settings, updated_at)
     VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (hotel_id) DO UPDATE
       SET settings = EXCLUDED.settings,
           updated_at = NOW()
     RETURNING hotel_id, settings, updated_at`,
    [hotelId, JSON.stringify(settings)]
  );

  invalidateHotelCache(hotelId);
  await writeAuditLog({
    actorId: actor.id,
    action: 'hotel_settings.replace',
    entity: 'hotel_settings',
    entityId: hotelId,
    hotelId,
    meta: { keys: Object.keys(settings) },
  });

  return rows[0];
}
