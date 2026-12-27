import * as Sentry from '@sentry/cloudflare';

const KEY = /^[a-z][a-z0-9]*(?:\.[a-z0-9_]+)+$/;

const GROUP_BY: Record<string, readonly string[]> = {
  'apns.non_200': ['status', 'reason'],
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !(value instanceof Error);
}

let reporting = false;

function report(args: readonly unknown[]): void {
  if (reporting) return;
  reporting = true;
  try {
    const [key] = args;
    if (typeof key !== 'string' || !KEY.test(key)) return;

    const error = args.find((arg) => arg instanceof Error);
    const detail = args.find(isPlainObject) ?? {};
    const tags: Record<string, string> = { event: key, domain: key.slice(0, key.indexOf('.')) };
    for (const [field, value] of Object.entries(detail)) {
      if (!field.endsWith('_id')) tags[field] = String(value).slice(0, 200);
    }

    Sentry.withScope((scope) => {
      scope.setTags(tags);
      scope.setFingerprint(
        error
          ? ['{{ default }}', key]
          : [key, ...(GROUP_BY[key] ?? []).map((field) => String(detail[field] ?? 'none'))],
      );
      if (error) Sentry.captureException(error);
      else Sentry.captureMessage(key, 'error');
    });
  } catch {
  } finally {
    reporting = false;
  }
}

export function installConsoleCapture(): void {
  const original = console.error.bind(console);
  console.error = (...args: unknown[]): void => {
    original(...args);
    report(args);
  };
}
