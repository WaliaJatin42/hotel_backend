import crypto from 'node:crypto';
import { query, tx } from '../../database/db.js';
import { cache } from '../../common/cache.js';
import { assertGuestVisible } from '../../common/guest-visibility.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';

const TIERS_CACHE_KEY = 'loyalty:tiers';

function generateMemberNo() {
  return `MBR-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

export async function listTiers(executor = { query }) {
  if (executor === query || !executor.release) {
    const cached = cache.get(TIERS_CACHE_KEY);
    if (cached) return cached;
  }

  const { rows } = await executor.query(
    `SELECT id, name, min_points, earn_multiplier, benefits, sort_order
     FROM loyalty_tiers
     ORDER BY min_points ASC, sort_order ASC`
  );

  if (!executor.release) {
    cache.set(TIERS_CACHE_KEY, rows);
  }
  return rows;
}

export async function replaceTiers(tiers, actor) {
  const saved = await tx(async (client) => {
    const sorted = [...tiers].sort((a, b) => a.min_points - b.min_points);
    const keepNames = sorted.map((t) => t.name);

    await client.query(
      `DELETE FROM loyalty_tiers WHERE NOT (name = ANY($1::text[]))`,
      [keepNames]
    );

    const results = [];
    for (const t of sorted) {
      const { rows } = await client.query(
        `INSERT INTO loyalty_tiers (name, min_points, earn_multiplier, benefits, sort_order)
         VALUES ($1, $2, $3, $4::jsonb, $5)
         ON CONFLICT (name) DO UPDATE SET
           min_points = EXCLUDED.min_points,
           earn_multiplier = EXCLUDED.earn_multiplier,
           benefits = EXCLUDED.benefits,
           sort_order = EXCLUDED.sort_order
         RETURNING id, name, min_points, earn_multiplier, benefits, sort_order`,
        [t.name, t.min_points, t.earn_multiplier, JSON.stringify(t.benefits), t.sort_order]
      );
      results.push(rows[0]);
    }
    return results;
  });

  cache.delete(TIERS_CACHE_KEY);
  await writeAuditLog({
    actorId: actor.id,
    action: 'loyalty.tiers_replace',
    entity: 'loyalty_tier',
    meta: { count: saved.length },
  });
  return saved;
}

export async function evaluateTierForLifetimePoints(client, lifetimePoints) {
  const { rows } = await client.query(
    `SELECT id
     FROM loyalty_tiers
     WHERE min_points <= $1
     ORDER BY min_points DESC, sort_order DESC
     LIMIT 1`,
    [lifetimePoints]
  );
  return rows[0]?.id ?? null;
}

async function ensureEnrolledLocked(client, guestId) {
  const { rows } = await client.query(
    `SELECT guest_id, member_no, tier_id, points_balance, lifetime_points, member_since
     FROM guest_loyalty
     WHERE guest_id = $1
     FOR UPDATE`,
    [guestId]
  );
  if (rows.length > 0) return rows[0];

  const tierId = await evaluateTierForLifetimePoints(client, 0);
  const { rows: inserted } = await client.query(
    `INSERT INTO guest_loyalty (guest_id, member_no, tier_id, points_balance, lifetime_points)
     VALUES ($1, $2, $3, 0, 0)
     ON CONFLICT (guest_id) DO NOTHING
     RETURNING guest_id, member_no, tier_id, points_balance, lifetime_points, member_since`,
    [guestId, generateMemberNo(), tierId]
  );
  if (inserted.length > 0) return inserted[0];

  const retry = await client.query(
    `SELECT guest_id, member_no, tier_id, points_balance, lifetime_points, member_since
     FROM guest_loyalty
     WHERE guest_id = $1
     FOR UPDATE`,
    [guestId]
  );
  return retry.rows[0];
}

export async function getGuestLoyalty(guestId, actor) {
  await assertGuestVisible({ query }, actor, guestId, 'loyalty.read');

  const { rows } = await query(
    `SELECT gl.guest_id, gl.member_no, gl.tier_id, lt.name AS tier_name,
            lt.earn_multiplier, gl.points_balance, gl.lifetime_points,
            gl.member_since::text AS member_since
     FROM guest_loyalty gl
     LEFT JOIN loyalty_tiers lt ON lt.id = gl.tier_id
     WHERE gl.guest_id = $1`,
    [guestId]
  );

  const { rows: txns } = await query(
    `SELECT id, hotel_id, txn_type, points, balance_after, reference_type,
            reference_id, expires_at::text AS expires_at, note, created_by, created_at
     FROM loyalty_transactions
     WHERE guest_id = $1
     ORDER BY created_at DESC, id DESC
     LIMIT 100`,
    [guestId]
  );

  return {
    account: rows[0] ?? null,
    transactions: txns,
  };
}

export async function earnPointsInTx(client, { guestId, hotelId = null, points, referenceType = 'reservation', referenceId = null, note = null, actorId = null }) {
  if (!guestId || points <= 0) return null;

  const account = await ensureEnrolledLocked(client, guestId);
  const newBalance = account.points_balance + points;
  const newLifetime = account.lifetime_points + points;
  const nextTierId = await evaluateTierForLifetimePoints(client, newLifetime);

  await client.query(
    `UPDATE guest_loyalty
     SET points_balance = $2, lifetime_points = $3, tier_id = $4
     WHERE guest_id = $1`,
    [guestId, newBalance, newLifetime, nextTierId]
  );

  const { rows } = await client.query(
    `INSERT INTO loyalty_transactions (
       guest_id, hotel_id, txn_type, points, balance_after,
       reference_type, reference_id, note, created_by
     )
     VALUES ($1, $2, 'earn', $3, $4, $5, $6, $7, $8)
     RETURNING id, txn_type, points, balance_after, created_at`,
    [guestId, hotelId, points, newBalance, referenceType, referenceId, note, actorId]
  );

  return { account: { ...account, points_balance: newBalance, lifetime_points: newLifetime, tier_id: nextTierId }, txn: rows[0] };
}

export async function redeemPoints(guestId, data, actor) {
  await assertGuestVisible({ query }, actor, guestId, 'loyalty.redeem');

  const result = await tx(async (client) => {
    const account = await ensureEnrolledLocked(client, guestId);
    if (account.points_balance < data.points) {
      throw new AppError(409, 'Insufficient loyalty points balance');
    }

    const newBalance = account.points_balance - data.points;
    await client.query(
      `UPDATE guest_loyalty SET points_balance = $2 WHERE guest_id = $1`,
      [guestId, newBalance]
    );

    const { rows } = await client.query(
      `INSERT INTO loyalty_transactions (
         guest_id, hotel_id, txn_type, points, balance_after,
         reference_type, reference_id, note, created_by
       )
       VALUES ($1, $2, 'redeem', $3, $4, $5, $6, $7, $8)
       RETURNING id, txn_type, points, balance_after, reference_type, reference_id, note, created_at`,
      [
        guestId,
        data.hotel_id ?? null,
        -data.points,
        newBalance,
        data.reference_type ?? 'manual',
        data.reference_id ?? null,
        data.note ?? null,
        actor.id,
      ]
    );

    return {
      points_balance: newBalance,
      lifetime_points: account.lifetime_points,
      tier_id: account.tier_id,
      transaction: rows[0],
    };
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'loyalty.redeem',
    entity: 'guest_loyalty',
    entityId: guestId,
    hotelId: data.hotel_id ?? null,
    meta: { points: -data.points, balance_after: result.points_balance },
  });
  return result;
}

export async function adjustPoints(guestId, data, actor) {
  await assertGuestVisible({ query }, actor, guestId, 'loyalty.adjust');

  const result = await tx(async (client) => {
    const account = await ensureEnrolledLocked(client, guestId);
    const newBalance = account.points_balance + data.points;
    if (newBalance < 0) {
      throw new AppError(409, 'Adjustment would make loyalty points balance negative');
    }

    const newLifetime =
      data.points > 0 ? account.lifetime_points + data.points : account.lifetime_points;
    const nextTierId = await evaluateTierForLifetimePoints(client, newLifetime);

    await client.query(
      `UPDATE guest_loyalty
       SET points_balance = $2, lifetime_points = $3, tier_id = $4
       WHERE guest_id = $1`,
      [guestId, newBalance, newLifetime, nextTierId]
    );

    const { rows } = await client.query(
      `INSERT INTO loyalty_transactions (
         guest_id, hotel_id, txn_type, points, balance_after,
         reference_type, note, created_by
       )
       VALUES ($1, $2, 'adjust', $3, $4, 'manual', $5, $6)
       RETURNING id, txn_type, points, balance_after, note, created_at`,
      [guestId, data.hotel_id ?? null, data.points, newBalance, data.reason, actor.id]
    );

    return {
      points_balance: newBalance,
      lifetime_points: newLifetime,
      tier_id: nextTierId,
      transaction: rows[0],
    };
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'loyalty.adjust',
    entity: 'guest_loyalty',
    entityId: guestId,
    hotelId: data.hotel_id ?? null,
    meta: { points: data.points, reason: data.reason, balance_after: result.points_balance },
  });
  return result;
}
