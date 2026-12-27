import { createKeyBody, type KeyMeta, type KeySummary, updateKeyBody } from '@notifi/contract';
import { type Context, Hono } from 'hono';
import { errBody, signedBody, t } from '../lib/respond.js';
import { seal } from '../lib/seal.js';
import { generateSendKey, hashKey, keyPrefix } from '../lib/sendkey.js';
import { LAST_SEEN_STALE_S, now } from '../lib/time.js';
import { signatureAuth, withDevice } from '../middleware.js';
import type { AppEnv } from '../types.js';

const MAX_ACTIVE_KEYS = 5;

export const keys = new Hono<AppEnv>();

keys.use('/keys/*', signatureAuth, async (c, next) => {
  await next();
  if (c.res.ok && now() - c.get('device').last_seen_at > LAST_SEEN_STALE_S) {
    await c.env.DB.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?')
      .bind(now(), c.get('device').id)
      .run();
  }
});

keys.get('/keys', withDevice, async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT id, meta_sealed, created_at, last_used_at, sent_count, revoked_at, is_critical
     FROM keys WHERE device_id = ? AND meta_sealed != '' ORDER BY id DESC`,
  )
    .bind(c.get('device').id)
    .all<KeySummary>();
  return c.json({ keys: rows.results });
});

keys.post('/keys', withDevice, async (c) => {
  const nowS = now();
  const device = c.get('device');
  const body = signedBody(c, createKeyBody);
  if (!body) return c.json(errBody('invalid_request', t(c).api.invalidCreateKeyBody), 400);

  const key = generateSendKey();
  const inserted = await c.env.DB.prepare(
    `INSERT INTO keys (device_id, meta_sealed, secret_hash, created_at, revoked_at)
     SELECT ?, '', ?, ?, ?
     WHERE (SELECT COUNT(*) FROM keys WHERE device_id = ? AND revoked_at IS NULL) < ?
     RETURNING id`,
  )
    .bind(device.id, hashKey(key), nowS, nowS, device.id, MAX_ACTIVE_KEYS)
    .first<{ id: number }>();
  if (!inserted) return c.json(errBody('invalid_request', t(c).api.activeKeyLimit), 400);

  const { id } = inserted;
  const meta: KeyMeta = { id, name: body.name, prefix: keyPrefix(key) };
  await c.env.DB.prepare('UPDATE keys SET meta_sealed = ?, revoked_at = NULL WHERE id = ?')
    .bind(await seal(device.encryption_public_key, 'key_meta', meta), id)
    .run();
  return c.json({ id, name: body.name, key }, 200);
});

async function updateKey(
  c: Context<AppEnv>,
  column: 'is_critical' | 'revoked_at',
  value: number,
): Promise<Response> {
  const updated = await c.env.DB.prepare(
    `UPDATE keys SET ${column} = ?
     WHERE id = ? AND device_id = ? AND revoked_at IS NULL RETURNING id`,
  )
    .bind(value, Number(c.req.param('id')), c.get('device').id)
    .first();
  if (!updated) return c.json(errBody('not_found', t(c).api.keyNotFound), 404);
  return c.body(null, 204);
}

keys.patch('/keys/:id', withDevice, async (c) => {
  const body = signedBody(c, updateKeyBody);
  if (!body) return c.json(errBody('invalid_request', t(c).api.invalidUpdateKeyBody), 400);
  return updateKey(c, 'is_critical', Number(body.is_critical));
});

keys.delete('/keys/:id', withDevice, (c) => updateKey(c, 'revoked_at', now()));
