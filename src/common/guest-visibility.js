import { getAccessibleHotelIds } from './hotel-access.js';
import { AppError } from './errors.js';

export async function getGuestVisibility(user, permissionKey = 'guest.read') {
  return getAccessibleHotelIds(user, permissionKey);
}

export async function assertGuestVisible(executor, user, guestId, permissionKey = 'guest.read') {
  const visibility = await getGuestVisibility(user, permissionKey);
  if (visibility.all) {
    return visibility;
  }

  if (visibility.hotelIds.length === 0) {
    throw new AppError(403, 'Forbidden');
  }

  const { rowCount } = await executor.query(
    `SELECT 1
     FROM guest_hotel_links
     WHERE guest_id = $1 AND hotel_id = ANY($2::uuid[])
     LIMIT 1`,
    [guestId, visibility.hotelIds]
  );

  if (rowCount === 0) {
    throw new AppError(403, 'Forbidden');
  }

  return visibility;
}
