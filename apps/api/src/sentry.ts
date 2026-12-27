import type { CloudflareOptions, ErrorEvent, Event } from '@sentry/cloudflare';
import { installConsoleCapture } from './lib/report.js';
import { hashKey } from './lib/sendkey.js';
import type { Env } from './types.js';

installConsoleCapture();

const SEND_KEY = /nk_[A-Za-z0-9_-]{8,}/g;

function token(key: string): string {
  return `key#${hashKey(key).slice(0, 8)}`;
}

function scrub(value: unknown, found: Set<string>, depth = 0): unknown {
  if (depth > 8) return value;
  if (typeof value === 'string') {
    return value.replace(SEND_KEY, (key) => {
      found.add(token(key));
      return token(key);
    });
  }
  if (Array.isArray(value)) return value.map((item) => scrub(item, found, depth + 1));
  if (typeof value === 'object' && value !== null) {
    const fields = value as Record<string, unknown>;
    for (const field of Object.keys(fields)) fields[field] = scrub(fields[field], found, depth + 1);
  }
  return value;
}

function redact<T extends Event>(event: T): T {
  const { method, url, headers } = event.request ?? {};
  const sent = [url, headers?.Authorization, headers?.authorization].join(' ').match(SEND_KEY)?.[0];
  if (event.request) event.request = { method, url: url?.split('?')[0] };

  const found = new Set<string>();
  scrub(event, found);
  const sendKey = sent ? token(sent) : found.size === 1 ? [...found][0] : undefined;
  if (sendKey) event.tags = { ...event.tags, send_key: sendKey };
  return event;
}

export function sentryOptions(env: Env): CloudflareOptions {
  return {
    dsn: env.SENTRY_DSN,
    environment: env.SENTRY_ENVIRONMENT,
    release: env.SENTRY_RELEASE,
    sendDefaultPii: false,
    tracesSampleRate: 0,
    beforeSend: (event: ErrorEvent) => redact(event),
  };
}
