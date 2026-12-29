import { Hono } from 'hono';
import { errBody } from '../lib/respond.js';
import { signatureAuth, withDevice } from '../middleware.js';
import type { AppEnv } from '../types.js';

export const socket = new Hono<AppEnv>();

socket.use('/socket', signatureAuth);

socket.get('/socket', withDevice, async (c) => {
  if (c.req.header('Upgrade') !== 'websocket') {
    return c.json(errBody('invalid_request', 'Expected a websocket upgrade.'), 426);
  }

  try {
    return await c.env.DEVICE_SOCKET.getByName(String(c.get('device').id)).fetch(c.req.raw);
  } catch (err) {
    if ((err as { retryable?: boolean }).retryable === true) {
      return c.body(null, 503, { 'Retry-After': '1' });
    }
    throw err;
  }
});
