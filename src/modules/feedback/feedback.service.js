import { query, tx } from '../../database/db.js';
import { enqueueOutboxEvent } from '../../common/outbox.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';

const FEEDBACK_COLUMNS = `
  id, hotel_id, guest_id, reservation_id, source,
  overall_rating, category_ratings, comment, is_complaint,
  status, response, responded_by, responded_at, created_at
`;

export async function listFeedback(hotelId, { status, is_complaint } = {}) {
  const conditions = ['hotel_id = $1'];
  const params = [hotelId];

  if (status) {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }
  if (is_complaint !== undefined) {
    params.push(is_complaint === 'true');
    conditions.push(`is_complaint = $${params.length}`);
  }

  const { rows } = await query(
    `SELECT ${FEEDBACK_COLUMNS}
     FROM guest_feedback
     WHERE ${conditions.join(' AND ')}
     ORDER BY created_at DESC
     LIMIT 100`,
    params
  );
  return rows;
}

export async function createFeedback(hotelId, data, actor) {
  const feedback = await tx(async (client) => {
    const { rowCount } = await client.query(
      `SELECT 1 FROM hotels WHERE id = $1 AND deleted_at IS NULL`,
      [hotelId]
    );
    if (rowCount === 0) throw new AppError(404, 'Hotel not found');

    const { rows } = await client.query(
      `INSERT INTO guest_feedback (
         hotel_id, guest_id, reservation_id, source,
         overall_rating, category_ratings, comment, is_complaint
       )
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8)
       RETURNING ${FEEDBACK_COLUMNS}`,
      [
        hotelId,
        data.guest_id ?? null,
        data.reservation_id ?? null,
        data.source,
        data.overall_rating ?? null,
        data.category_ratings ? JSON.stringify(data.category_ratings) : null,
        data.comment ?? null,
        data.is_complaint,
      ]
    );
    const row = rows[0];

    if (row.is_complaint) {
      await enqueueOutboxEvent(client, {
        hotelId,
        eventType: 'feedback.complaint_created',
        payload: { feedback_id: row.id, guest_id: row.guest_id, overall_rating: row.overall_rating },
      });
    }
    return row;
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'guest_feedback.create',
    entity: 'guest_feedback',
    entityId: feedback.id,
    hotelId,
    meta: { is_complaint: feedback.is_complaint, overall_rating: feedback.overall_rating },
  });
  return feedback;
}

export async function updateFeedback(hotelId, id, data, actor) {
  const updated = await tx(async (client) => {
    const { rows: existingRows } = await client.query(
      `SELECT ${FEEDBACK_COLUMNS} FROM guest_feedback WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [id, hotelId]
    );
    const existing = existingRows[0];
    if (!existing) throw new AppError(404, 'Feedback not found');

    const responding = data.response !== undefined && data.response !== null;
    const { rows } = await client.query(
      `UPDATE guest_feedback
       SET status = $3,
           response = $4,
           is_complaint = $5,
           responded_by = CASE WHEN $6::boolean THEN $7::uuid ELSE responded_by END,
           responded_at = CASE WHEN $6::boolean THEN NOW() ELSE responded_at END
       WHERE id = $1 AND hotel_id = $2
       RETURNING ${FEEDBACK_COLUMNS}`,
      [
        id,
        hotelId,
        data.status ?? existing.status,
        data.response !== undefined ? data.response : existing.response,
        data.is_complaint ?? existing.is_complaint,
        responding,
        actor.id,
      ]
    );
    return rows[0];
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'guest_feedback.update',
    entity: 'guest_feedback',
    entityId: id,
    hotelId,
    meta: { status: updated.status },
  });
  return updated;
}
