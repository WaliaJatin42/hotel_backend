import crypto from 'node:crypto';

const adapters = new Map();
export const fakeAdapterLog = [];

const fakeAdapter = {
  async testConnection({ hotelChannel }) {
    return { ok: true, external_hotel_id: hotelChannel.external_hotel_id, message: 'Fake connection OK' };
  },
  async pushAri({ hotelChannel, updates }) {
    fakeAdapterLog.push({
      type: 'push_ari',
      hotel_channel_id: hotelChannel.id,
      updates,
      at: new Date().toISOString(),
    });
    return {
      ok: true,
      http_status: 200,
      external_ref: `ari_${crypto.randomUUID()}`,
      response: { accepted: updates.length },
    };
  },
  async acknowledgeBooking({ externalBookingId }) {
    return { ok: true, external_ref: externalBookingId };
  },
};

adapters.set('fake', fakeAdapter);
adapters.set('website', fakeAdapter);

export function registerChannelAdapter(adapterKey, adapter) {
  adapters.set(adapterKey, adapter);
}

export function getChannelAdapter(adapterKey) {
  return adapters.get(adapterKey) ?? fakeAdapter;
}

export function resetFakeAdapter() {
  fakeAdapterLog.length = 0;
  adapters.set('fake', fakeAdapter);
}

const SECRET_KEYS = /pass|secret|token|key|auth|credential/i;

export function redactSensitive(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(redactSensitive);
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (SECRET_KEYS.test(k)) {
      out[k] = '[REDACTED]';
    } else if (v && typeof v === 'object') {
      out[k] = redactSensitive(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function getWebhookSecret() {
  return process.env.CHANNEL_WEBHOOK_SECRET || process.env.JWT_SECRET || 'dev-channel-secret';
}

export function signChannelWebhook(rawBody) {
  return crypto.createHmac('sha256', getWebhookSecret()).update(rawBody).digest('hex');
}

export function verifyChannelWebhook(rawBody, signature) {
  if (!signature || !rawBody) return false;
  const expected = signChannelWebhook(rawBody);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(signature), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
