import { loadUserPermissions } from './permissions.js';

export async function getAccessibleHotelIds(user, permissionKey) {
  if (user.isSuperAdmin) {
    return { all: true, hotelIds: null };
  }

  const permissions = await loadUserPermissions(user.id);
  if (permissions.global.has(permissionKey)) {
    return { all: true, hotelIds: null };
  }

  const hotelIds = [];
  for (const [hotelId, keys] of permissions.byHotel.entries()) {
    if (keys.has(permissionKey)) {
      hotelIds.push(hotelId);
    }
  }

  return { all: false, hotelIds };
}
