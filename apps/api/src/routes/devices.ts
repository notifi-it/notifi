import { registerDeviceBody, updateDeviceSettingsBody } from '@notifi/contract';
import { Hono } from 'hono';
import { fromB64 } from '../lib/bytes.js';
import { encryptField, tokenHmacHex } from '../lib/fieldcrypto.js';
import { errBody, signedBody, t } from '../lib/respond.js';
import { now } from '../lib/time.js';
import { signatureAuth } from '../middleware.js';
import type { AppEnv } from '../types.js';

export const devices = new Hono<AppEnv>();

devices.use('/devices', signatureAuth);
devices.use('/devices/settings', signatureAuth);

devices.post('/devices', async (c) => {
  const nowS = now();
  const body = signedBody(c, registerDeviceBody);
  if (!body) return c.json(errBody('invalid_request', t(c).api.invalidDeviceBody), 400);
  if (body.public_key !== c.get('publicKey')) {
    return c.json(errBody('invalid_request', t(c).api.publicKeyMismatch), 400);
  }

  try {
    await crypto.subtle.importKey(
      'raw',
      fromB64(body.encryption_public_key),
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      [],
    );
  } catch {
    return c.json(errBody('invalid_request', t(c).api.invalidEncryptionKey), 400);
  }

  const token = body.apns_token;
  const tokenHmac = token ? tokenHmacHex(c.env, token) : `none:${body.public_key}`;

  const retireOthers = c.env.DB.prepare(
    `UPDATE devices SET apns_token = '', apns_token_hmac = 'retired:' || id
     WHERE apns_token_hmac = ? AND public_key != ?`,
  ).bind(tokenHmac, body.public_key);

  const upsert = c.env.DB.prepare(
    `INSERT INTO devices
       (public_key, encryption_public_key, apns_token, apns_token_hmac, platform, app_version, created_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(public_key) DO UPDATE SET
       encryption_public_key = excluded.encryption_public_key,
       apns_token            = excluded.apns_token,
       apns_token_hmac       = excluded.apns_token_hmac,
       platform              = excluded.platform,
       app_version           = excluded.app_version,
       last_seen_at          = excluded.last_seen_at
     RETURNING id AS device_id, strict_send`,
  ).bind(
    body.public_key,
    body.encryption_public_key,
    token ? await encryptField(c.env, token) : '',
    tokenHmac,
    body.platform,
    body.app_version,
    nowS,
    nowS,
  );

  const register = async () => {
    await retireOthers.run();
    return upsert.first();
  };
  return c.json(await register().catch(register), 200);
});

devices.patch('/devices/settings', async (c) => {
  const body = signedBody(c, updateDeviceSettingsBody);
  if (!body) return c.json(errBody('invalid_request', t(c).api.invalidDeviceSettingsBody), 400);

  const updated = await c.env.DB.prepare(
    'UPDATE devices SET strict_send = ?, last_seen_at = ? WHERE public_key = ? RETURNING id',
  )
    .bind(Number(body.strict_send), now(), c.get('publicKey'))
    .first();
  if (!updated) return c.json(errBody('unknown_device', t(c).api.unknownDevice), 401);
  return c.body(null, 204);
});
