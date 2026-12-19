import { LRUCache } from 'lru-cache';

const store = new LRUCache({
  max: 5_000,
  ttl: 5 * 60_000,
});

export function get(key) {
  return store.get(key);
}

export function set(key, value, ttlMs) {
  if (ttlMs !== undefined) {
    store.set(key, value, { ttl: ttlMs });
  } else {
    store.set(key, value);
  }
}

export function del(key) {
  store.delete(key);
}

export function deleteByPrefix(prefix) {
  const keysToDelete = [];
  for (const key of store.keys()) {
    if (key.startsWith(prefix)) {
      keysToDelete.push(key);
    }
  }
  for (const key of keysToDelete) {
    store.delete(key);
  }
}

export const cache = {
  get,
  set,
  delete: del,
  deleteByPrefix,
};

export function invalidateHotelCache(hotelId) {
  deleteByPrefix(`hotel:${hotelId}:`);
}
