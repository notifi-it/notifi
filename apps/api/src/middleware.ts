import type { MiddlewareHandler } from 'hono';
import { errBody, t } from './lib/respond.js';
import { verifyDeviceSignature } from './lib/signature.js';
import type { AppEnv, DeviceRow } from './types.js';

export const ipLimiter: MiddlewareHandler<AppEnv> = async (c, next) => {
  const ip = c.req.header('CF-Connecting-IP') ?? '';
  const { success } = await c.env.SEND_IP_LIMIT.limit({ key: ip });
  if (!success) {
    c.header('Retry-After', '60');
    return c.json(errBody('rate_limited', t(c).api.rateLimitedIP), 429);
  }
  return next();
};

export const signatureAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const rawBody = await c.req.arrayBuffer();
  const error = await verifyDeviceSignature(c.req.raw, rawBody);
  if (error) {
    const { staleTimestamp, badSignature } = t(c).api;
    return c.json(errBody(error, error === 'stale_timestamp' ? staleTimestamp : badSignature), 401);
  }

  c.set('rawBody', rawBody);
  c.set('publicKey', c.req.header('X-Notifi-Public-Key')!);
  return next();
};

export const withDevice: MiddlewareHandler<AppEnv> = async (c, next) => {
  const device = await c.env.DB.prepare(
    'SELECT id, encryption_public_key, last_seen_at, seq_counter FROM devices WHERE public_key = ?',
  )
    .bind(c.get('publicKey'))
    .first<DeviceRow>();
  if (!device) return c.json(errBody('unknown_device', t(c).api.unknownDevice), 401);

  c.set('device', device);
  return next();
};
