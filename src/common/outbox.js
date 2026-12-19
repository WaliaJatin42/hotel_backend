import { tx } from '../database/db.js';

const handlers = new Map();

export function registerOutboxHandler(eventType, handler) {
  const list = handlers.get(eventType) ?? [];
  list.push(handler);
  handlers.set(eventType, list);
}

export async function enqueueOutboxEvent(client, { hotelId = null, eventType, payload = {} }) {
  await client.query(
    `INSERT INTO outbox_events (hotel_id, event_type, payload, status)
     VALUES ($1, $2, $3::jsonb, 'pending')`,
    [hotelId, eventType, JSON.stringify(payload)]
  );
}

export async function processPendingOutboxEvents(limit = 50, maxAttempts = 5) {
  let processed = 0;
  let failed = 0;

  await tx(async (client) => {
    const { rows } = await client.query(
      `SELECT id, hotel_id, event_type, payload, attempts
       FROM outbox_events
       WHERE status = 'pending' AND processed_at IS NULL
       ORDER BY id ASC
       LIMIT $1
       FOR UPDATE SKIP LOCKED`,
      [limit]
    );

    for (const event of rows) {
      const eventHandlers = handlers.get(event.event_type) ?? [];
      try {
        for (const fn of eventHandlers) {
          await fn(event);
        }
        await client.query(
          `UPDATE outbox_events
           SET status = 'processed', processed_at = NOW(), attempts = attempts + 1, last_error = NULL
           WHERE id = $1`,
          [event.id]
        );
        processed += 1;
      } catch (err) {
        const nextAttempts = event.attempts + 1;
        const nextStatus = nextAttempts >= maxAttempts ? 'failed' : 'pending';
        await client.query(
          `UPDATE outbox_events
           SET status = $2, attempts = $3, last_error = $4
           WHERE id = $1`,
          [event.id, nextStatus, nextAttempts, err?.message?.slice(0, 500) || 'Handler error']
        );
        failed += 1;
      }
    }
  });

  return { processed, failed };
}
