import { query, tx } from '../../database/db.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';
import { loadUserPermissions } from '../../common/permissions.js';

const handlers = new Map();

export function registerApprovalHandler(actionKey, fn) {
  handlers.set(actionKey, fn);
}

function matchesConditions(conditions, { amount = null } = {}) {
  if (!conditions || typeof conditions !== 'object') return true;
  if (conditions.amount_gte !== undefined) {
    if (amount === null || Number(amount) < Number(conditions.amount_gte)) return false;
  }
  if (conditions.amount_gt !== undefined) {
    if (amount === null || Number(amount) <= Number(conditions.amount_gt)) return false;
  }
  return true;
}

async function hasPerm(actor, hotelId, key) {
  if (actor.isSuperAdmin) return true;
  const perms = await loadUserPermissions(actor.id);
  if (perms.global.has(key)) return true;
  if (hotelId && perms.byHotel.get(hotelId)?.has(key)) return true;
  return false;
}

// ==================== POLICIES ====================

export async function listPolicies() {
  const { rows } = await query(
    `SELECT id, hotel_id, action_key, name, conditions, steps, expires_after_hours, is_active, created_at
     FROM approval_policies ORDER BY action_key, hotel_id NULLS LAST`
  );
  return rows;
}
export async function createPolicy(data, actor) {
  const { rows } = await query(
    `INSERT INTO approval_policies (
       hotel_id, action_key, name, conditions, steps, expires_after_hours, is_active
     )
     VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7)
     RETURNING id, hotel_id, action_key, name, conditions, steps, expires_after_hours, is_active, created_at`,
    [data.hotel_id ?? null, data.action_key, data.name, JSON.stringify(data.conditions), JSON.stringify(data.steps), data.expires_after_hours, data.is_active]
  );
  await writeAuditLog({ actorId: actor.id, action: 'approval_policy.create', entity: 'approval_policy', entityId: rows[0].id, hotelId: data.hotel_id ?? null });
  return rows[0];
}
export async function updatePolicy(id, data, actor) {
  const { rows: exRows } = await query(
    `SELECT id, hotel_id, action_key, name, conditions, steps, expires_after_hours, is_active
     FROM approval_policies WHERE id = $1`, [id]
  );
  if (!exRows[0]) throw new AppError(404, 'Approval policy not found');
  const ex = exRows[0];
  const { rows } = await query(
    `UPDATE approval_policies
     SET name = $2, conditions = $3::jsonb, steps = $4::jsonb,
         expires_after_hours = $5, is_active = $6
     WHERE id = $1
     RETURNING id, hotel_id, action_key, name, conditions, steps, expires_after_hours, is_active, created_at`,
    [
      id,
      data.name ?? ex.name,
      JSON.stringify(data.conditions ?? ex.conditions),
      JSON.stringify(data.steps ?? ex.steps),
      data.expires_after_hours ?? ex.expires_after_hours,
      data.is_active ?? ex.is_active,
    ]
  );
  await writeAuditLog({ actorId: actor.id, action: 'approval_policy.update', entity: 'approval_policy', entityId: id, hotelId: ex.hotel_id });
  return rows[0];
}
export async function deletePolicy(id, actor) {
  const { rowCount } = await query(`DELETE FROM approval_policies WHERE id = $1`, [id]);
  if (rowCount === 0) throw new AppError(404, 'Approval policy not found');
  await writeAuditLog({ actorId: actor.id, action: 'approval_policy.delete', entity: 'approval_policy', entityId: id });
}

// ==================== GUARD & REQUEST LIFECYCLE ====================

export async function guardApproval(actionKey, {
  hotelId = null,
  actor,
  amount = null,
  entityType = null,
  entityId = null,
  summary,
  payload = {},
  reason = null,
}) {
  if (await hasPerm(actor, hotelId, 'approval.bypass')) {
    return { proceed: true };
  }

  const { rows: policies } = await query(
    `SELECT id, hotel_id, action_key, name, conditions, steps, expires_after_hours
     FROM approval_policies
     WHERE action_key = $1 AND is_active = TRUE
       AND (hotel_id = $2 OR hotel_id IS NULL)
     ORDER BY hotel_id NULLS LAST`,
    [actionKey, hotelId]
  );

  const matched = policies.find((p) => matchesConditions(p.conditions, { amount }));
  if (!matched) {
    return { proceed: true };
  }

  const expiresAt = new Date(Date.now() + Number(matched.expires_after_hours) * 3600_000).toISOString();
  const { rows } = await query(
    `INSERT INTO approval_requests (
       hotel_id, policy_id, action_key, entity_type, entity_id,
       summary, payload, amount, status, current_step, requested_by, reason, expires_at
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,'pending',1,$9,$10,$11::timestamptz)
     RETURNING id, hotel_id, policy_id, action_key, entity_type, entity_id,
               summary, payload, amount, status, current_step, requested_by, reason, expires_at, created_at`,
    [
      hotelId,
      matched.id,
      actionKey,
      entityType,
      entityId,
      summary,
      JSON.stringify(payload),
      amount,
      actor.id,
      reason,
      expiresAt,
    ]
  );

  await writeAuditLog({
    actorId: actor.id,
    action: 'approval.requested',
    entity: 'approval_request',
    entityId: rows[0].id,
    hotelId,
    meta: { action_key: actionKey, amount, policy_id: matched.id },
  });
  return { proceed: false, request: rows[0] };
}

export async function listInbox(actor) {
  const { rows } = await query(
    `SELECT id, hotel_id, policy_id, action_key, entity_type, entity_id,
            summary, amount, status, current_step, requested_by, reason, expires_at, created_at
     FROM approval_requests
     WHERE status = 'pending' AND expires_at > NOW() AND requested_by <> $1
     ORDER BY created_at ASC LIMIT 100`,
    [actor.id]
  );
  return rows;
}

export async function listMyRequests(actor) {
  const { rows } = await query(
    `SELECT id, hotel_id, policy_id, action_key, entity_type, entity_id,
            summary, amount, status, current_step, reason, expires_at, executed_at, error, created_at
     FROM approval_requests
     WHERE requested_by = $1
     ORDER BY created_at DESC LIMIT 100`,
    [actor.id]
  );
  return rows;
}

export async function listHotelApprovals(hotelId, { status } = {}) {
  const conditions = ['hotel_id = $1'];
  const params = [hotelId];
  if (status) {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }
  const { rows } = await query(
    `SELECT id, hotel_id, policy_id, action_key, entity_type, entity_id,
            summary, amount, status, current_step, requested_by, reason, expires_at, executed_at, error, created_at
     FROM approval_requests WHERE ${conditions.join(' AND ')}
     ORDER BY created_at DESC LIMIT 100`,
    params
  );
  return rows;
}

export async function getApprovalById(id, actor) {
  const { rows } = await query(
    `SELECT id, hotel_id, policy_id, action_key, entity_type, entity_id,
            summary, payload, amount, status, current_step, requested_by,
            reason, expires_at, executed_at, error, created_at
     FROM approval_requests WHERE id = $1`,
    [id]
  );
  const reqRow = rows[0];
  if (!reqRow) throw new AppError(404, 'Approval request not found');
  const canReadAll = await hasPerm(actor, reqRow.hotel_id, 'approval.read_all');
  const canDecide = await hasPerm(actor, reqRow.hotel_id, 'approval.decide');
  if (reqRow.requested_by !== actor.id && !canReadAll && !canDecide) {
    throw new AppError(403, 'Forbidden');
  }
  const { rows: decisions } = await query(
    `SELECT id, request_id, step_no, decided_by, decision, note, decided_at
     FROM approval_decisions WHERE request_id = $1 ORDER BY decided_at ASC`,
    [id]
  );
  return { ...reqRow, decisions };
}

export async function decideApproval(requestId, { decision, note }, actor) {
  let out;
  try {
    out = await tx(async (client) => {
      const { rows } = await client.query(
        `SELECT r.id, r.hotel_id, r.policy_id, r.action_key, r.payload, r.amount,
                r.status, r.current_step, r.requested_by, r.expires_at,
                p.steps
         FROM approval_requests r
         JOIN approval_policies p ON p.id = r.policy_id
         WHERE r.id = $1
         FOR UPDATE OF r`,
        [requestId]
      );
      const reqRow = rows[0];
      if (!reqRow) throw new AppError(404, 'Approval request not found');
      if (reqRow.status !== 'pending') {
        throw new AppError(409, `Approval request is already ${reqRow.status}`);
      }
      if (new Date(reqRow.expires_at) <= new Date()) {
        await client.query(`UPDATE approval_requests SET status = 'expired' WHERE id = $1`, [requestId]);
        throw new AppError(409, 'Approval request has expired');
      }
      // Strict segregation of duties: nobody can approve their own request.
      if (reqRow.requested_by === actor.id) {
        throw new AppError(403, 'Requester cannot decide their own approval request');
      }

      const steps = Array.isArray(reqRow.steps) ? reqRow.steps : [];
      const curStep = steps[reqRow.current_step - 1];
      if (curStep?.permission && !(await hasPerm(actor, reqRow.hotel_id, curStep.permission))) {
        throw new AppError(403, `Missing step permission: ${curStep.permission}`);
      }

      await client.query(
        `INSERT INTO approval_decisions (request_id, step_no, decided_by, decision, note)
         VALUES ($1,$2,$3,$4,$5)`,
        [requestId, reqRow.current_step, actor.id, decision, note ?? null]
      );

      if (decision === 'reject') {
        await client.query(`UPDATE approval_requests SET status = 'rejected' WHERE id = $1`, [requestId]);
        return { id: requestId, status: 'rejected', hotel_id: reqRow.hotel_id };
      }

      const { rows: cnt } = await client.query(
        `SELECT count(*)::int AS c FROM approval_decisions
         WHERE request_id = $1 AND step_no = $2 AND decision = 'approve'`,
        [requestId, reqRow.current_step]
      );
      const minApprovals = Number(curStep?.min_approvals ?? 1);
      if (cnt[0].c < minApprovals) {
        return { id: requestId, status: 'pending', current_step: reqRow.current_step, hotel_id: reqRow.hotel_id };
      }

      if (reqRow.current_step < steps.length) {
        const nextStep = reqRow.current_step + 1;
        await client.query(`UPDATE approval_requests SET current_step = $2 WHERE id = $1`, [requestId, nextStep]);
        return { id: requestId, status: 'pending', current_step: nextStep, hotel_id: reqRow.hotel_id };
      }

      // Final step approved -> execute registered handler inside this transaction!
      const handler = handlers.get(reqRow.action_key);
      if (!handler) {
        await client.query(
          `UPDATE approval_requests SET status = 'approved', executed_at = NOW() WHERE id = $1`,
          [requestId]
        );
        return { id: requestId, status: 'approved', hotel_id: reqRow.hotel_id };
      }

      try {
        await handler(client, reqRow, actor);
        await client.query(
          `UPDATE approval_requests SET status = 'executed', executed_at = NOW(), error = NULL WHERE id = $1`,
          [requestId]
        );
        return { id: requestId, status: 'executed', hotel_id: reqRow.hotel_id };
      } catch (err) {
        await client.query(
          `UPDATE approval_requests SET status = 'failed', error = $2 WHERE id = $1`,
          [requestId, (err?.message || 'Execution failed').slice(0, 500)]
        );
        return { id: requestId, status: 'failed', error: err.message, hotel_id: reqRow.hotel_id };
      }
    });
  } catch (err) {
    if (err?.code === '23505') {
      throw new AppError(409, 'You have already submitted a decision for this request');
    }
    throw err;
  }

  await writeAuditLog({ actorId: actor.id, action: `approval.${decision}`, entity: 'approval_request', entityId: requestId, hotelId: out.hotel_id, meta: { final_status: out.status } });
  return out;
}

export async function cancelApproval(requestId, actor) {
  const { rows } = await query(
    `SELECT id, requested_by, status, hotel_id FROM approval_requests WHERE id = $1`,
    [requestId]
  );
  const reqRow = rows[0];
  if (!reqRow) throw new AppError(404, 'Approval request not found');
  if (reqRow.requested_by !== actor.id && !actor.isSuperAdmin) {
    throw new AppError(403, 'Only the requester can cancel a pending request');
  }
  if (reqRow.status !== 'pending') throw new AppError(409, `Cannot cancel request in status '${reqRow.status}'`);

  await query(`UPDATE approval_requests SET status = 'cancelled' WHERE id = $1`, [requestId]);
  await writeAuditLog({ actorId: actor.id, action: 'approval.cancelled', entity: 'approval_request', entityId: requestId, hotelId: reqRow.hotel_id });
  return { id: requestId, status: 'cancelled' };
}

export async function expirePendingApprovals() {
  const { rowCount } = await query(
    `UPDATE approval_requests SET status = 'expired'
     WHERE status = 'pending' AND expires_at <= NOW()`
  );
  return { expired: rowCount };
}
