import crypto from 'node:crypto';
import { AppError } from '../../common/errors.js';

function getWebhookSecret() {
  return process.env.PAYMENT_WEBHOOK_SECRET || 'dev-webhook-secret';
}

export function signWebhookPayload(rawPayload, secret = getWebhookSecret()) {
  const body = typeof rawPayload === 'string' ? rawPayload : JSON.stringify(rawPayload);
  return crypto.createHmac('sha256', secret).update(body).digest('hex');
}

const mockAdapter = {
  name: 'mock',

  async createCheckout({ paymentId, amount, currencyCode }) {
    const gatewayRef = `gw_${crypto.randomBytes(6).toString('hex')}`;
    return {
      gateway: 'mock',
      gatewayRef,
      checkoutUrl: `https://pay.example.local/checkout/${gatewayRef}?amount=${amount}&currency=${currencyCode}&ref=${paymentId}`,
    };
  },

  async capture({ gatewayRef }) {
    return { gatewayRef, status: 'captured' };
  },

  async refund({ gatewayRef, amount }) {
    return { gatewayRef: `ref_${crypto.randomBytes(6).toString('hex')}`, originalRef: gatewayRef, amount, status: 'succeeded' };
  },

  verifyWebhook(rawBody, signatureHeader) {
    if (!signatureHeader || typeof signatureHeader !== 'string') {
      return false;
    }
    const expected = signWebhookPayload(rawBody);
    const a = Buffer.from(signatureHeader, 'hex');
    const b = Buffer.from(expected, 'hex');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  },
};

const adapters = new Map([['mock', mockAdapter]]);

export function registerPaymentGateway(name, adapter) {
  adapters.set(name, adapter);
}

export function getPaymentGateway(name = 'mock') {
  const adapter = adapters.get(name);
  if (!adapter) {
    throw new AppError(400, `Unsupported payment gateway: ${name}`);
  }
  return adapter;
}
