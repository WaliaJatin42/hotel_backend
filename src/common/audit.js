import { query } from '../database/db.js';

export async function writeAuditLog({
  actorId = null,
  action,
  entity,
  entityId = null,
  hotelId = null,
  meta = {},
}) {
  try {
    await query(
      `INSERT INTO audit_logs (actor_id, action, entity, entity_id, hotel_id, meta)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        actorId,
        action,
        entity,
        entityId !== null && entityId !== undefined ? String(entityId) : null,
        hotelId,
        JSON.stringify(meta),
      ]
    );
  } catch (err) {
    console.error('Audit log write failed:', err);
  }
}
