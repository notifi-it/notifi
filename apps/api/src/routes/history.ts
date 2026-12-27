import { type HistoryMessage, historyQuery } from '@notifi/contract';
import { Hono } from 'hono';
import { errBody, t } from '../lib/respond.js';
import { now } from '../lib/time.js';
import { signatureAuth, withDevice } from '../middleware.js';
import type { AppEnv } from '../types.js';

export const history = new Hono<AppEnv>();

history.use('/history', signatureAuth);

history.get('/history', withDevice, async (c) => {
  const device = c.get('device');
  const parsed = historyQuery.safeParse(c.req.query());
  if (!parsed.success) {
    return c.json(errBody('invalid_request', t(c).api.invalidHistoryQuery), 400);
  }
  const { ack = 0, limit = 50 } = parsed.data;

  if (ack > 0 && ack <= device.seq_counter) {
    const [, deleted] = await c.env.DB.batch([
      c.env.DB.prepare(
        'UPDATE devices SET acked_id = MAX(acked_id, ?), last_seen_at = ? WHERE id = ?',
      ).bind(ack, now(), device.id),
      c.env.DB.prepare('DELETE FROM messages WHERE device_id = ? AND device_seq <= ?').bind(
        device.id,
        ack,
      ),
    ]);
    const collected = deleted?.meta.changes ?? 0;
    if (collected > 0) {
      c.env.COLLECT_EVENTS.writeDataPoint({ indexes: [String(device.id)], doubles: [collected] });
    }
  }

  const { results } = await c.env.DB.prepare(
    `SELECT device_seq AS id, content_sealed, key_id, created_at, occurred_at
     FROM messages WHERE device_id = ? ORDER BY device_seq ASC LIMIT ?`,
  )
    .bind(device.id, limit)
    .all<HistoryMessage>();

  return c.json({ messages: results, latest_id: results.at(-1)?.id ?? null });
});
