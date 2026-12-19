import net from 'node:net';
import { AppError } from '../../common/errors.js';

function isPrivateIPv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return false;
}

function isPrivateIPv6(ip) {
  const lower = ip.toLowerCase();
  if (lower === '::1' || lower === '::' || lower.startsWith('::ffff:')) {
    const v4 = lower.startsWith('::ffff:') ? lower.slice(7) : null;
    return v4 ? isPrivateIPv4(v4) : true;
  }
  if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80')) return true;
  return false;
}

export function assertSafeWebhookUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new AppError(400, 'Invalid webhook URL');
  }

  if (parsed.protocol !== 'https:') {
    throw new AppError(400, 'Webhook URL must use HTTPS');
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    throw new AppError(400, 'Webhook URL cannot target localhost or internal hostnames');
  }

  const ipType = net.isIP(host);
  if (ipType === 4 && isPrivateIPv4(host)) {
    throw new AppError(400, 'Webhook URL cannot target private IPv4 ranges');
  }
  if (ipType === 6 && isPrivateIPv6(host)) {
    throw new AppError(400, 'Webhook URL cannot target private IPv6 ranges');
  }

  return parsed.toString();
}
