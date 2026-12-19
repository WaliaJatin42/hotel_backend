import crypto from 'node:crypto';
import argon2 from 'argon2';
import { query, tx } from '../../database/db.js';
import { signAccessToken, signMfaPendingToken } from '../../common/auth.js';
import { loadUserPermissions } from '../../common/permissions.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';
import { recordLoginEvent } from '../security/security.service.js';

const MAX_FAILED_ATTEMPTS = 5;
const INVALID_CREDENTIALS_MESSAGE = 'Invalid email or password';

export function getRefreshTokenDays() {
  const days = Number(process.env.REFRESH_TOKEN_DAYS);
  return Number.isFinite(days) && days > 0 ? days : 7;
}

function generateRefreshToken() {
  return crypto.randomBytes(48).toString('base64url');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function getRefreshExpiresAt() {
  return new Date(Date.now() + getRefreshTokenDays() * 24 * 60 * 60 * 1000);
}

function serializePermissions(permissions) {
  return {
    global: Array.from(permissions.global),
    byHotel: Object.fromEntries(
      Array.from(permissions.byHotel.entries(), ([hotelId, keys]) => [
        hotelId,
        Array.from(keys),
      ])
    ),
  };
}

export async function login(email, password, deviceInfo = null, ipAddress = null) {
  const { rows } = await query(
    `SELECT id, email, password_hash, name, is_super_admin, is_active,
            mfa_enabled, token_version,
            failed_logins, locked_until, last_login_at, created_at, updated_at
     FROM users
     WHERE LOWER(email) = LOWER($1)
       AND deleted_at IS NULL
       AND is_active = TRUE`,
    [email]
  );

  const user = rows[0];
  if (!user) {
    await recordLoginEvent({ emailAttempted: email, success: false, reason: 'bad_password', ipAddress, userAgent: deviceInfo });
    await writeAuditLog({
      actorId: null,
      action: 'auth.login_failed',
      entity: 'user',
      meta: { email, reason: 'user_not_found', deviceInfo },
    });
    throw new AppError(401, INVALID_CREDENTIALS_MESSAGE);
  }

  if (user.locked_until && new Date(user.locked_until) > new Date()) {
    await recordLoginEvent({ userId: user.id, emailAttempted: email, success: false, reason: 'locked', ipAddress, userAgent: deviceInfo });
    await writeAuditLog({
      actorId: user.id,
      action: 'auth.login_failed',
      entity: 'user',
      entityId: user.id,
      meta: { email, reason: 'account_locked', locked_until: user.locked_until, deviceInfo },
    });
    throw new AppError(401, INVALID_CREDENTIALS_MESSAGE);
  }

  const valid = await argon2.verify(user.password_hash, password);
  if (!valid) {
    const { rows: failedRows } = await query(
      `UPDATE users
       SET failed_logins = failed_logins + 1,
           locked_until = CASE
             WHEN failed_logins + 1 >= $2
               THEN NOW() + INTERVAL '15 minutes'
             ELSE locked_until
           END,
           updated_at = NOW()
       WHERE id = $1
       RETURNING failed_logins, locked_until`,
      [user.id, MAX_FAILED_ATTEMPTS]
    );
    const failed = failedRows[0];
    await recordLoginEvent({ userId: user.id, emailAttempted: email, success: false, reason: 'bad_password', ipAddress, userAgent: deviceInfo });
    await writeAuditLog({
      actorId: user.id,
      action: 'auth.login_failed',
      entity: 'user',
      entityId: user.id,
      meta: {
        email,
        reason: 'invalid_password',
        failed_logins: failed?.failed_logins,
        locked: Boolean(failed?.locked_until && new Date(failed.locked_until) > new Date()),
        deviceInfo,
      },
    });
    throw new AppError(401, INVALID_CREDENTIALS_MESSAGE);
  }

  if (user.mfa_enabled) {
    return {
      mfa_required: true,
      mfa_token: signMfaPendingToken(user.id),
    };
  }

  const refreshToken = generateRefreshToken();
  const tokenHash = hashToken(refreshToken);
  const expiresAt = getRefreshExpiresAt();

  const updatedUser = await tx(async (client) => {
    const { rows: updatedRows } = await client.query(
      `UPDATE users
       SET failed_logins = 0,
           locked_until = NULL,
           last_login_at = NOW(),
           updated_at = NOW()
       WHERE id = $1
       RETURNING id, email, name, is_super_admin, is_active, token_version,
                 last_login_at, created_at, updated_at`,
      [user.id]
    );

    await client.query(
      `INSERT INTO refresh_tokens (user_id, token_hash, expires_at, device_info, ip_address, user_agent, last_used_at)
       VALUES ($1, $2, $3, $4, $5::inet, $6, NOW())`,
      [user.id, tokenHash, expiresAt, deviceInfo, ipAddress || null, deviceInfo]
    );

    return updatedRows[0];
  });

  await recordLoginEvent({ userId: updatedUser.id, emailAttempted: email, success: true, reason: 'ok', ipAddress, userAgent: deviceInfo });
  const accessToken = signAccessToken(updatedUser.id, updatedUser.is_super_admin, updatedUser.token_version);
  return { accessToken, refreshToken, user: updatedUser };
}

export async function refresh(rawRefreshToken, deviceInfo = null) {
  if (!rawRefreshToken) {
    throw new AppError(401, 'Invalid refresh token');
  }

  const incomingHash = hashToken(rawRefreshToken);

  const result = await tx(async (client) => {
    const { rows } = await client.query(
      `SELECT id, user_id, expires_at, revoked_at
       FROM refresh_tokens
       WHERE token_hash = $1
       FOR UPDATE`,
      [incomingHash]
    );

    const tokenRow = rows[0];
    if (!tokenRow) {
      return { status: 'invalid' };
    }

    // Return instead of throwing so the revocation commit is not rolled back.
    if (tokenRow.revoked_at !== null) {
      await client.query(
        `UPDATE refresh_tokens
         SET revoked_at = NOW()
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [tokenRow.user_id]
      );
      return { status: 'reused', userId: tokenRow.user_id };
    }

    if (new Date(tokenRow.expires_at) <= new Date()) {
      return { status: 'expired' };
    }

    const { rows: userRows } = await client.query(
      `SELECT id, is_super_admin
       FROM users
       WHERE id = $1 AND deleted_at IS NULL AND is_active = TRUE`,
      [tokenRow.user_id]
    );

    const user = userRows[0];
    if (!user) {
      return { status: 'invalid' };
    }

    await client.query(
      `UPDATE refresh_tokens
       SET revoked_at = NOW()
       WHERE id = $1`,
      [tokenRow.id]
    );

    const newRefreshToken = generateRefreshToken();
    const newTokenHash = hashToken(newRefreshToken);
    const expiresAt = getRefreshExpiresAt();

    await client.query(
      `INSERT INTO refresh_tokens (user_id, token_hash, expires_at, device_info)
       VALUES ($1, $2, $3, $4)`,
      [user.id, newTokenHash, expiresAt, deviceInfo]
    );

    const accessToken = signAccessToken(user.id, user.is_super_admin);
    return { status: 'ok', accessToken, refreshToken: newRefreshToken };
  });

  if (result.status !== 'ok') {
    if (result.status === 'reused') {
      await writeAuditLog({
        actorId: result.userId,
        action: 'auth.refresh_token_reused',
        entity: 'refresh_token',
        entityId: result.userId,
        meta: { deviceInfo },
      });
    }
    throw new AppError(401, 'Invalid refresh token');
  }

  return { accessToken: result.accessToken, refreshToken: result.refreshToken };
}

export async function logout(rawRefreshToken) {
  if (!rawRefreshToken) {
    return;
  }

  const tokenHash = hashToken(rawRefreshToken);
  await query(
    `UPDATE refresh_tokens
     SET revoked_at = NOW()
     WHERE token_hash = $1 AND revoked_at IS NULL`,
    [tokenHash]
  );
}

export async function getMe(userId) {
  const { rows } = await query(
    `SELECT id, email, name, is_super_admin, is_active,
            last_login_at, created_at, updated_at
     FROM users
     WHERE id = $1 AND deleted_at IS NULL AND is_active = TRUE`,
    [userId]
  );

  const user = rows[0];
  if (!user) {
    throw new AppError(404, 'User not found');
  }

  const permissions = await loadUserPermissions(user.id);
  return { user, permissions: serializePermissions(permissions) };
}
