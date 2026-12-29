import {
  MESSAGE_MAX,
  type MessageContent,
  OCCURRED_AT_MAX_SKEW_MS,
  type PublicErrorCode,
  SEND_KEYS_MAX,
  SEND_KEYS_SEPARATOR,
  type SendParams,
  type SendResponse,
  type SendResult,
  sendParams,
  TITLE_MAX,
  UNCOLLECTED_MAX,
} from '@notifi/contract';
import { copyFor, fmt, SOURCE_LANGUAGE } from '@notifi/copy';
import { type Context, Hono } from 'hono';
import { push } from '../lib/apns.js';
import { errBody, t } from '../lib/respond.js';
import { seal } from '../lib/seal.js';
import { hashKey, keyPrefix } from '../lib/sendkey.js';
import { MESSAGE_BACKSTOP_S, now, PER_DEVICE_WINDOW_S, perDeviceLimit } from '../lib/time.js';
import type { AppEnv } from '../types.js';

const PUSH_BUDGET_BYTES = 4000;
const PREVIEW_MESSAGE_MAX = 1000;
const MINIMAL_MESSAGE_MAX = 200;

interface KeyDeviceRow {
  key_id: number;
  is_critical: number;
  device_id: number;
  seq_counter: number;
  acked_id: number;
  apns_token: string;
  apns_token_hmac: string;
  encryption_public_key: string;
  strict_send: number;
  platform: string;
}

interface Failure {
  status: 400 | 401 | 422 | 429;
  code: PublicErrorCode;
  message: string;
  retryAfter?: number;
}

function failure(status: Failure['status'], code: PublicErrorCode, message: string): Failure {
  return { status, code, message };
}

function nonEmpty(warnings: string[]): string[] | undefined {
  return warnings.length > 0 ? warnings : undefined;
}

function parseKeys(raw: string): string[] | undefined {
  const keys = raw.split(SEND_KEYS_SEPARATOR).map((k) => k.trim());
  const valid =
    keys.length <= SEND_KEYS_MAX && !keys.includes('') && new Set(keys).size === keys.length;
  return valid ? keys : undefined;
}

async function lookupKey(c: Context<AppEnv>, key: string): Promise<KeyDeviceRow | null> {
  return c.env.DB.prepare(
    `SELECT k.id AS key_id, k.is_critical, d.id AS device_id, d.seq_counter, d.acked_id,
            d.apns_token, d.apns_token_hmac, d.encryption_public_key, d.strict_send, d.platform
     FROM keys k JOIN devices d ON d.id = k.device_id
     WHERE k.secret_hash = ? AND k.revoked_at IS NULL`,
  )
    .bind(hashKey(key))
    .first<KeyDeviceRow>();
}

async function pushPayload(
  id: number,
  row: KeyDeviceRow,
  content: MessageContent,
  sealed?: string,
): Promise<object> {
  return {
    aps: {
      alert: { title: copyFor(SOURCE_LANGUAGE).push.fallbackTitle },
      sound: 'default',
      ...(content.is_critical ? { 'interruption-level': 'time-sensitive' } : {}),
      'mutable-content': 1,
      'thread-id': `key-${row.key_id}`,
    },
    notifi: { id, sealed: sealed ?? (await seal(row.encryption_public_key, 'content', content)) },
  };
}

function payloadBytes(payload: object): number {
  return new TextEncoder().encode(JSON.stringify(payload)).length;
}

export const send = new Hono<AppEnv>();

send.use('/send', async (c, next) => {
  c.header('Access-Control-Allow-Origin', '*');
  c.header('Cache-Control', 'no-store');
  return next();
});

send.options('/send', (c) => {
  c.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  c.header('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  return c.body(null, 204);
});

send.on(['GET', 'POST'], '/send', async (c) => {
  const nowS = now();

  let bodyParams: Record<string, unknown> = {};
  if (c.req.method === 'POST') {
    const isJson = c.req.header('content-type')?.includes('application/json');
    try {
      bodyParams = await (isJson ? c.req.json() : c.req.parseBody());
    } catch {
    }
  }

  const merged: Record<string, unknown> = { ...bodyParams, ...c.req.query() };
  if (merged.key === undefined) {
    merged.key = c.req.header('authorization')?.match(/^bearer (.+)$/i)?.[1]?.trim();
  }

  const parsed = sendParams.safeParse(merged);
  if (!parsed.success) {
    return c.json(errBody('invalid_request', t(c).api.invalidSendParams), 400);
  }
  const input = parsed.data;

  const invalidKeys = errBody(
    'invalid_request',
    fmt(t(c).api.invalidSendKeys, { max: SEND_KEYS_MAX }),
  );
  const keys = parseKeys(input.key);
  if (!keys) return c.json(invalidKeys, 400);

  const occurredAt = input.occurred_at;
  if (occurredAt !== undefined && occurredAt > nowS * 1000 + OCCURRED_AT_MAX_SKEW_MS) {
    return c.json(errBody('invalid_request', t(c).api.occurredAtTooFuture), 400);
  }

  const rows = await Promise.all(keys.map((key) => lookupKey(c, key)));
  const live = rows.filter((row) => row !== null);
  if (new Set(live.map((row) => row.platform)).size !== live.length) {
    return c.json(invalidKeys, 400);
  }

  const warnings: string[] = [];
  if (input.title.length > TITLE_MAX) {
    input.title = input.title.slice(0, TITLE_MAX);
    warnings.push(fmt(t(c).api.titleCropped, { max: TITLE_MAX }));
  }
  if (input.message && input.message.length > MESSAGE_MAX) {
    input.message = input.message.slice(0, MESSAGE_MAX);
    warnings.push(fmt(t(c).api.messageCropped, { max: MESSAGE_MAX }));
  }

  const results: SendResult[] = [];
  const failures: Failure[] = [];
  for (const [i, key] of keys.entries()) {
    const row = rows[i];
    const outcome = row
      ? await deliver(c, row, input, warnings, nowS)
      : failure(401, 'unknown_key', t(c).api.unknownKey);
    if (Array.isArray(outcome)) {
      results.push({ key: keyPrefix(key), ok: true, warnings: nonEmpty(outcome) });
    } else {
      failures.push(outcome);
      const { code, message } = outcome;
      results.push({ key: keyPrefix(key), ok: false, error: { code, message } });
    }
  }

  const sent = results.length - failures.length;
  const fanout = results.length > 1 ? { sent, results } : {};
  const first = failures[0];
  if (first && sent === 0) {
    if (first.retryAfter !== undefined) c.header('Retry-After', String(first.retryAfter));
    return c.json({ ...errBody(first.code, first.message), ...fanout }, first.status);
  }
  const allWarnings = [...new Set(results.flatMap((r) => r.warnings ?? []))];
  const body: SendResponse = { ok: true, ...fanout, warnings: nonEmpty(allWarnings) };
  return c.json(body, 202);
});

async function deliver(
  c: Context<AppEnv>,
  row: KeyDeviceRow,
  input: SendParams,
  shared: string[],
  nowS: number,
): Promise<string[] | Failure> {
  if (row.seq_counter - row.acked_id >= UNCOLLECTED_MAX) {
    return failure(429, 'uncollected_limit', t(c).api.uncollectedLimit);
  }

  const w = nowS - (nowS % PER_DEVICE_WINDOW_S);
  const limit = perDeviceLimit(c.env);
  const allowed = await c.env.DB.prepare(
    `UPDATE devices SET
       rl_window_count = CASE WHEN rl_window_start = ? THEN rl_window_count + 1 ELSE 1 END,
       rl_window_start = ?,
       seq_counter     = seq_counter + 1
     WHERE id = ?
       AND (rl_window_start != ? OR rl_window_count < ?)
     RETURNING seq_counter`,
  )
    .bind(w, w, row.device_id, w, limit)
    .first<{ seq_counter: number }>();

  if (!allowed) {
    const still = await c.env.DB.prepare('SELECT id FROM devices WHERE id = ?')
      .bind(row.device_id)
      .first();
    if (!still) return failure(401, 'unknown_key', t(c).api.unknownKey);
    return {
      ...failure(429, 'rate_limited', fmt(t(c).api.rateLimitedAccount, { max: limit })),
      retryAfter: w + PER_DEVICE_WINDOW_S - nowS,
    };
  }
  const deviceSeq = allowed.seq_counter;

  const keyLive = await c.env.DB.prepare(
    `UPDATE keys SET sent_count = sent_count + 1, last_used_at = ?
     WHERE id = ? AND revoked_at IS NULL
     RETURNING id`,
  )
    .bind(nowS, row.key_id)
    .first();
  if (!keyLive) return failure(401, 'unknown_key', t(c).api.unknownKey);

  const critical = input.is_critical === true && row.is_critical === 1;
  const warnings =
    input.is_critical && !critical ? [...shared, t(c).api.criticalNotAllowed] : shared;
  if (row.strict_send === 1 && warnings.length > 0) {
    return failure(422, 'invalid_content', t(c).api.strictContentRejected);
  }

  const { title, message, link, image, occurred_at } = input;
  const content: MessageContent = {
    title,
    message,
    link,
    image,
    key_id: row.key_id,
    created_at: nowS,
    occurred_at,
    is_critical: critical,
  };
  const sealed = await seal(row.encryption_public_key, 'content', content);
  const expiresAt = nowS + MESSAGE_BACKSTOP_S;

  await c.env.DB.prepare(
    `INSERT INTO messages
       (device_id, device_seq, key_id, content_sealed, created_at, expires_at, occurred_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(row.device_id, deviceSeq, row.key_id, sealed, nowS, expiresAt, occurred_at ?? null)
    .run();

  const preview = { ...content, link: undefined, message: message?.slice(0, PREVIEW_MESSAGE_MAX) };
  const minimal = { ...preview, image: undefined, message: message?.slice(0, MINIMAL_MESSAGE_MAX) };

  let payload = await pushPayload(deviceSeq, row, content, sealed);
  for (const fallback of [preview, minimal]) {
    if (payloadBytes(payload) <= PUSH_BUDGET_BYTES) break;
    payload = await pushPayload(deviceSeq, row, fallback);
  }

  const pushed = await push(c.env, row, payload, expiresAt, nowS, String(deviceSeq));
  let outcome = pushed ? 'pushed' : 'failed';
  if (row.apns_token === '') {
    outcome = row.apns_token_hmac.startsWith('retired:') ? 'retired' : 'no-permission';
  }
  c.env.SEND_EVENTS.writeDataPoint({
    indexes: [String(row.device_id)],
    blobs: [String(row.key_id), outcome, critical ? 'critical' : 'normal'],
    doubles: [payloadBytes(payload)],
  });

  const socket = c.env.DEVICE_SOCKET.getByName(String(row.device_id));
  c.executionCtx.waitUntil(socket.notify(deviceSeq, pushed).catch(() => {}));

  return warnings;
}
