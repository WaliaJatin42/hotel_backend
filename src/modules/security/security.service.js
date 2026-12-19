import crypto from 'node:crypto';
import argon2 from 'argon2';
import { query, tx } from '../../database/db.js';
import { signAccessToken, verifyMfaPendingToken } from '../../common/auth.js';
import { decryptSecret, encryptSecret } from '../../common/crypto.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';
import { getRefreshTokenDays } from '../auth/auth.service.js';
import { generateTotpSecret, verifyTotpCode } from './totp.js';

const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password123', '12345678', '123456789',
  'qwerty123', 'admin123', 'welcome1', 'letmein1', 'changeme',
]);
const PASSWORD_HISTORY_LIMIT = 5;

function sha256(v) {
  return crypto.createHash('sha256').update(String(v)).digest('hex');
}

function generateToken() {
  return crypto.randomBytes(32).toString('base64url');
}

function generateRecoveryCodes(count = 8) {
  return Array.from({ length: count }, () => crypto.randomBytes(5).toString('hex'));
}

export function assertPasswordPolicy(password) {
  if (!password || password.length < 8) {
    throw new AppError(400, 'Password must be at least 8 characters long');
  }
  if (COMMON_PASSWORDS.has(password.toLowerCase())) {
    throw new AppError(400, 'Password is too common; choose a stronger password');
  }
}

async function assertNotInPasswordHistory(client, userId, newPassword) {
  const { rows } = await client.query(
    `SELECT password_hash FROM password_history
     WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [userId, PASSWORD_HISTORY_LIMIT]
  );
  for (const r of rows) {
    if (await argon2.verify(r.password_hash, newPassword)) {
      throw new AppError(400, `Cannot reuse any of the last ${PASSWORD_HISTORY_LIMIT} passwords`);
    }
  }
}

export async function recordLoginEvent({ userId = null, emailAttempted = null, success, reason = 'ok', ipAddress = null, userAgent = null }) {
  try {
    await query(
      `INSERT INTO login_events (user_id, email_attempted, success, reason, ip_address, user_agent)
       VALUES ($1,$2,$3,$4,$5::inet,$6)`,
      [userId, emailAttempted, Boolean(success), reason, ipAddress || null, userAgent || null]
    );
  } catch {
    // Non-blocking login event log
  }
}

async function issueUserToken(client, { userId, purpose, ttlMinutes, createdBy = null }) {
  // Invalidate any previous unused tokens for the same user & purpose.
  await client.query(
    `UPDATE user_tokens SET used_at = NOW()
     WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL`,
    [userId, purpose]
  );
  const rawToken = generateToken();
  const expiresAt = new Date(Date.now() + ttlMinutes * 60_000);
  await client.query(
    `INSERT INTO user_tokens (user_id, purpose, token_hash, expires_at, created_by)
     VALUES ($1,$2,$3,$4::timestamptz,$5)`,
    [userId, purpose, sha256(rawToken), expiresAt.toISOString(), createdBy]
  );
  return { token: rawToken, expires_at: expiresAt };
}

async function assertNotLastSuperAdmin(client, userId) {
  const { rows } = await client.query(
    `SELECT is_super_admin FROM users WHERE id = $1 AND deleted_at IS NULL`,
    [userId]
  );
  if (!rows[0]?.is_super_admin) return;
  const { rows: cnt } = await client.query(
    `SELECT count(*)::int AS c FROM users
     WHERE is_super_admin = TRUE AND is_active = TRUE AND deleted_at IS NULL AND id <> $1`,
    [userId]
  );
  if (cnt[0].c === 0) {
    throw new AppError(409, 'Cannot perform this action on the last active super-admin');
  }
}

// ==================== PASSWORD RESET & INVITES ====================

export async function forgotPassword(email) {
  const genericMsg = { message: 'If the account exists, a password reset link has been sent.' };
  const { rows } = await query(
    `SELECT id FROM users WHERE LOWER(email) = LOWER($1) AND deleted_at IS NULL AND is_active = TRUE`,
    [email]
  );
  if (rows.length === 0) return genericMsg;

  await tx((client) =>
    issueUserToken(client, { userId: rows[0].id, purpose: 'password_reset', ttlMinutes: 30 })
  );
  return genericMsg;
}

export async function adminSendResetLink(targetUserId, actor) {
  const issued = await tx(async (client) => {
    const { rowCount } = await client.query(
      `SELECT 1 FROM users WHERE id = $1 AND deleted_at IS NULL AND is_active = TRUE`,
      [targetUserId]
    );
    if (rowCount === 0) throw new AppError(404, 'Active user not found');
    return issueUserToken(client, {
      userId: targetUserId,
      purpose: 'password_reset',
      ttlMinutes: 30,
      createdBy: actor.id,
    });
  });
  await writeAuditLog({ actorId: actor.id, action: 'auth.reset_link_sent', entity: 'user', entityId: targetUserId });
  return { message: 'Reset link issued', expires_at: issued.expires_at, ...(process.env.NODE_ENV !== 'production' ? { token: issued.token } : {}) };
}

export async function createInviteTokenForUser(targetUserId, actorId = null) {
  return tx((client) =>
    issueUserToken(client, { userId: targetUserId, purpose: 'invite', ttlMinutes: 72 * 60, createdBy: actorId })
  );
}

async function consumeTokenAndSetPassword(rawToken, purpose, newPassword) {
  assertPasswordPolicy(newPassword);
  const hash = sha256(rawToken);

  return tx(async (client) => {
    const { rows } = await client.query(
      `SELECT id, user_id, expires_at, used_at
       FROM user_tokens
       WHERE token_hash = $1 AND purpose = $2
       FOR UPDATE`,
      [hash, purpose]
    );
    const tok = rows[0];
    if (!tok || tok.used_at !== null || new Date(tok.expires_at) <= new Date()) {
      throw new AppError(400, 'Invalid or expired token');
    }

    await assertNotInPasswordHistory(client, tok.user_id, newPassword);
    const newHash = await argon2.hash(newPassword);

    await client.query(`UPDATE user_tokens SET used_at = NOW() WHERE id = $1`, [tok.id]);
    await client.query(
      `UPDATE users
       SET password_hash = $2,
           token_version = token_version + 1,
           password_changed_at = NOW(),
           must_change_password = FALSE,
           failed_logins = 0,
           locked_until = NULL,
           updated_at = NOW()
       WHERE id = $1`,
      [tok.user_id, newHash]
    );
    await client.query(`INSERT INTO password_history (user_id, password_hash) VALUES ($1,$2)`, [tok.user_id, newHash]);
    await client.query(`UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`, [tok.user_id]);
    return { user_id: tok.user_id };
  });
}

export async function resetPassword(rawToken, newPassword) {
  const res = await consumeTokenAndSetPassword(rawToken, 'password_reset', newPassword);
  await writeAuditLog({ actorId: res.user_id, action: 'auth.password_reset', entity: 'user', entityId: res.user_id });
  return { reset: true };
}

export async function acceptInvite(rawToken, password) {
  const res = await consumeTokenAndSetPassword(rawToken, 'invite', password);
  await writeAuditLog({ actorId: res.user_id, action: 'auth.invite_accepted', entity: 'user', entityId: res.user_id });
  return { accepted: true };
}

export async function changePassword(userId, currentPassword, newPassword) {
  assertPasswordPolicy(newPassword);
  await tx(async (client) => {
    const { rows } = await client.query(
      `SELECT password_hash FROM users WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
      [userId]
    );
    if (!rows[0] || !(await argon2.verify(rows[0].password_hash, currentPassword))) {
      throw new AppError(401, 'Current password is incorrect');
    }
    await assertNotInPasswordHistory(client, userId, newPassword);
    const newHash = await argon2.hash(newPassword);
    await client.query(
      `UPDATE users
       SET password_hash = $2, token_version = token_version + 1,
           password_changed_at = NOW(), must_change_password = FALSE, updated_at = NOW()
       WHERE id = $1`,
      [userId, newHash]
    );
    await client.query(`INSERT INTO password_history (user_id, password_hash) VALUES ($1,$2)`, [userId, newHash]);
    await client.query(`UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`, [userId]);
  });
  await writeAuditLog({ actorId: userId, action: 'auth.password_changed', entity: 'user', entityId: userId });
  return { changed: true };
}

// ==================== MFA (TOTP + recovery codes) ====================

export async function setupMfa(userId) {
  const secret = generateTotpSecret();
  const enc = encryptSecret(secret);
  await query(
    `INSERT INTO user_mfa_factors (user_id, factor_type, secret_encrypted, confirmed_at)
     VALUES ($1,'totp',$2,NULL)
     ON CONFLICT (user_id, factor_type) DO UPDATE SET
       secret_encrypted = EXCLUDED.secret_encrypted,
       confirmed_at = NULL`,
    [userId, enc]
  );
  return { secret, otpauth_uri: `otpauth://totp/HotelSystem:${userId}?secret=${secret}&issuer=HotelSystem` };
}

export async function confirmMfa(userId, code) {
  const recoveryCodes = generateRecoveryCodes(8);
  await tx(async (client) => {
    const { rows } = await client.query(
      `SELECT id, secret_encrypted FROM user_mfa_factors WHERE user_id = $1 AND factor_type = 'totp' FOR UPDATE`,
      [userId]
    );
    if (!rows[0]) throw new AppError(400, 'Run MFA setup first');
    const secret = decryptSecret(rows[0].secret_encrypted);
    if (!verifyTotpCode(secret, code)) {
      throw new AppError(400, 'Invalid TOTP verification code');
    }

    await client.query(`UPDATE user_mfa_factors SET confirmed_at = NOW(), last_used_at = NOW() WHERE id = $1`, [rows[0].id]);
    await client.query(`UPDATE users SET mfa_enabled = TRUE, updated_at = NOW() WHERE id = $1`, [userId]);
    await client.query(`DELETE FROM user_recovery_codes WHERE user_id = $1`, [userId]);
    for (const rc of recoveryCodes) {
      await client.query(
        `INSERT INTO user_recovery_codes (user_id, code_hash) VALUES ($1,$2)`,
        [userId, sha256(rc)]
      );
    }
  });
  await writeAuditLog({ actorId: userId, action: 'auth.mfa_enabled', entity: 'user', entityId: userId });
  return { mfa_enabled: true, recovery_codes: recoveryCodes };
}

export async function disableMfa(userId, code) {
  await tx(async (client) => {
    await assertNotLastSuperAdmin(client, userId);
    const { rows } = await client.query(
      `SELECT id, secret_encrypted FROM user_mfa_factors WHERE user_id = $1 AND factor_type = 'totp'`,
      [userId]
    );
    if (!rows[0]) throw new AppError(400, 'MFA is not enabled');
    const secret = decryptSecret(rows[0].secret_encrypted);
    if (!verifyTotpCode(secret, code)) {
      throw new AppError(400, 'Invalid TOTP code');
    }
    await client.query(`DELETE FROM user_mfa_factors WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM user_recovery_codes WHERE user_id = $1`, [userId]);
    await client.query(`UPDATE users SET mfa_enabled = FALSE, updated_at = NOW() WHERE id = $1`, [userId]);
  });
  await writeAuditLog({ actorId: userId, action: 'auth.mfa_disabled', entity: 'user', entityId: userId });
  return { mfa_enabled: false };
}

export async function verifyMfaLogin(mfaPendingToken, code, { ipAddress = null, userAgent = null } = {}) {
  const payload = verifyMfaPendingToken(mfaPendingToken);
  if (!payload) throw new AppError(401, 'Invalid or expired MFA session');

  const userId = payload.sub;
  const result = await tx(async (client) => {
    const { rows: uRows } = await client.query(
      `SELECT id, email, name, is_super_admin, is_active, token_version
       FROM users WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
      [userId]
    );
    const user = uRows[0];
    if (!user || !user.is_active) throw new AppError(401, 'Unauthorized');

    const { rows: fRows } = await client.query(
      `SELECT id, secret_encrypted FROM user_mfa_factors
       WHERE user_id = $1 AND factor_type = 'totp' AND confirmed_at IS NOT NULL`,
      [userId]
    );
    if (!fRows[0]) throw new AppError(401, 'MFA factor not found');

    const secret = decryptSecret(fRows[0].secret_encrypted);
    let ok = verifyTotpCode(secret, code);
    let usedRecovery = false;

    if (!ok) {
      const rcHash = sha256(code);
      const rcRes = await client.query(
        `UPDATE user_recovery_codes SET used_at = NOW()
         WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL
         RETURNING id`,
        [userId, rcHash]
      );
      if (rcRes.rowCount > 0) {
        ok = true;
        usedRecovery = true;
      }
    }

    if (!ok) {
      return { ok: false, user };
    }

    await client.query(`UPDATE user_mfa_factors SET last_used_at = NOW() WHERE id = $1`, [fRows[0].id]);
    const refreshToken = crypto.randomBytes(48).toString('base64url');
    const expiresAt = new Date(Date.now() + getRefreshTokenDays() * 86400_000);
    await client.query(
      `INSERT INTO refresh_tokens (user_id, token_hash, expires_at, device_info, ip_address, user_agent, last_used_at)
       VALUES ($1,$2,$3,$4,$5::inet,$6,NOW())`,
      [user.id, sha256(refreshToken), expiresAt, userAgent, ipAddress || null, userAgent]
    );
    const accessToken = signAccessToken(user.id, user.is_super_admin, user.token_version);
    return { ok: true, user, accessToken, refreshToken, usedRecovery };
  });

  if (!result.ok) {
    await recordLoginEvent({ userId, emailAttempted: result.user.email, success: false, reason: 'mfa_failed', ipAddress, userAgent });
    throw new AppError(401, 'Invalid MFA code');
  }
  await recordLoginEvent({ userId, emailAttempted: result.user.email, success: true, reason: 'ok', ipAddress, userAgent });
  return {
    accessToken: result.accessToken,
    refreshToken: result.refreshToken,
    user: { id: result.user.id, email: result.user.email, name: result.user.name, is_super_admin: result.user.is_super_admin },
    ...(result.usedRecovery ? { warning: 'Recovery code used; consider regenerating codes' } : {}),
  };
}

export async function adminResetMfa(targetUserId, actor) {
  await tx(async (client) => {
    await assertNotLastSuperAdmin(client, targetUserId);
    await client.query(`DELETE FROM user_mfa_factors WHERE user_id = $1`, [targetUserId]);
    await client.query(`DELETE FROM user_recovery_codes WHERE user_id = $1`, [targetUserId]);
    await client.query(
      `UPDATE users SET mfa_enabled = FALSE, token_version = token_version + 1, updated_at = NOW() WHERE id = $1`,
      [targetUserId]
    );
    await client.query(`UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`, [targetUserId]);
  });
  await writeAuditLog({ actorId: actor.id, action: 'auth.mfa_reset', entity: 'user', entityId: targetUserId });
  return { mfa_enabled: false };
}

// ==================== SESSIONS, FORCE LOGOUT & LOGIN EVENTS ====================

export async function listMySessions(userId) {
  const { rows } = await query(
    `SELECT id, device_info, ip_address::text AS ip_address, user_agent,
            last_used_at, expires_at, revoked_at
     FROM refresh_tokens
     WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > NOW()
     ORDER BY last_used_at DESC NULLS LAST, expires_at DESC`,
    [userId]
  );
  return rows;
}

export async function revokeMySession(userId, sessionId) {
  const { rowCount } = await query(
    `UPDATE refresh_tokens SET revoked_at = NOW()
     WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`,
    [sessionId, userId]
  );
  if (rowCount === 0) throw new AppError(404, 'Active session not found');
}

export async function forceLogoutUser(targetUserId, actor) {
  const res = await tx(async (client) => {
    const { rows } = await client.query(
      `UPDATE users SET token_version = token_version + 1, updated_at = NOW()
       WHERE id = $1 AND deleted_at IS NULL
       RETURNING id, token_version`,
      [targetUserId]
    );
    if (rows.length === 0) throw new AppError(404, 'User not found');
    const tokRes = await client.query(
      `UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`,
      [targetUserId]
    );
    return { token_version: rows[0].token_version, revoked_sessions: tokRes.rowCount };
  });
  await writeAuditLog({ actorId: actor.id, action: 'auth.force_logout', entity: 'user', entityId: targetUserId, meta: res });
  return res;
}

export async function listLoginEvents({ userId, ip } = {}) {
  const conditions = [];
  const params = [];
  if (userId) {
    params.push(userId);
    conditions.push(`user_id = $${params.length}`);
  }
  if (ip) {
    params.push(ip);
    conditions.push(`ip_address = $${params.length}::inet`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const { rows } = await query(
    `SELECT id, user_id, email_attempted, success, reason, ip_address::text AS ip_address, user_agent, created_at
     FROM login_events ${where}
     ORDER BY created_at DESC LIMIT 200`,
    params
  );
  return rows;
}
