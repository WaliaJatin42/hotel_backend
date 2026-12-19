import crypto from 'node:crypto';
import { query } from '../../database/db.js';
import { decryptSecret } from '../../common/crypto.js';

const customAdapters = new Map();

/**
 * Allows swapping channel adapters (or injecting fakes in tests) without touching business logic.
 */
export function registerNotificationAdapter(channel, adapter) {
  customAdapters.set(channel, adapter);
}

export function clearCustomNotificationAdapters() {
  customAdapters.clear();
}

const defaultEmailAdapter = {
  async send({ to, subject, body, config }) {
    const provider = config?.provider || 'mock_email';
    return {
      provider,
      providerRef: `${provider}_${crypto.randomUUID()}`,
      accepted: true,
      meta: { to, subjectLength: subject?.length ?? 0, bodyLength: body?.length ?? 0 },
    };
  },
};

const defaultInAppAdapter = {
  async send({ notification, userId, title, body, link, severity }) {
    if (!userId) {
      throw new Error('In-app notification requires recipient userId');
    }
    const { rows } = await query(
      `INSERT INTO in_app_notifications (user_id, hotel_id, title, body, link, severity)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [userId, notification?.hotel_id ?? null, title || 'Notification', body ?? null, link ?? null, severity || 'info']
    );
    return {
      provider: 'in_app',
      providerRef: rows[0].id,
      accepted: true,
    };
  },
};

const stubAdapter = (channel) => ({
  async send({ to }) {
    return {
      provider: `mock_${channel}`,
      providerRef: `${channel}_${crypto.randomUUID()}`,
      accepted: true,
      meta: { to },
    };
  },
});

export function getNotificationAdapter(channel) {
  if (customAdapters.has(channel)) return customAdapters.get(channel);
  if (channel === 'email') return defaultEmailAdapter;
  if (channel === 'in_app') return defaultInAppAdapter;
  return stubAdapter(channel);
}

export async function getActiveProviderConfig(hotelId, channel) {
  const { rows } = await query(
    `SELECT id, hotel_id, channel, provider, config_encrypted, from_name, from_address
     FROM notification_providers
     WHERE channel = $2 AND is_active = TRUE
       AND (hotel_id = $1 OR hotel_id IS NULL)
     ORDER BY CASE WHEN hotel_id = $1 THEN 0 ELSE 1 END
     LIMIT 1`,
    [hotelId ?? null, channel]
  );
  if (rows.length === 0) return null;
  const row = rows[0];
  let decrypted = {};
  try {
    decrypted = JSON.parse(decryptSecret(row.config_encrypted));
  } catch {
    decrypted = {};
  }
  return {
    id: row.id,
    provider: row.provider,
    from_name: row.from_name,
    from_address: row.from_address,
    ...decrypted,
  };
}

function getWebhookSecret() {
  return process.env.NOTIFICATION_WEBHOOK_SECRET || process.env.JWT_SECRET || 'dev-webhook-secret';
}

export function signNotificationWebhook(rawBody) {
  return crypto.createHmac('sha256', getWebhookSecret()).update(rawBody).digest('hex');
}

export function verifyNotificationWebhook(rawBody, signature) {
  if (!signature || !rawBody) return false;
  const expected = signNotificationWebhook(rawBody);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(signature), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function signUnsubscribeToken({ guestId, channel, address, ttlDays = 30 }) {
  const payload = {
    guest_id: guestId ?? null,
    channel,
    address,
    exp: Math.floor(Date.now() / 1000) + ttlDays * 86400,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', getWebhookSecret()).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyUnsubscribeToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', getWebhookSecret()).update(body).digest('base64url');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(sig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    if (!parsed.channel || !parsed.address) return null;
    return parsed;
  } catch {
    return null;
  }
}
