import { createHash } from 'node:crypto';
import { fromB64 } from './bytes.js';
import { now, REPLAY_WINDOW_S } from './time.js';

export async function verifyDeviceSignature(
  req: Request,
  rawBody: ArrayBuffer,
): Promise<'bad_signature' | 'stale_timestamp' | null> {
  const pk = req.headers.get('X-Notifi-Public-Key');
  const ts = req.headers.get('X-Notifi-Timestamp');
  const sig = req.headers.get('X-Notifi-Signature');
  if (!pk || !ts || !sig || !/^\d{1,12}$/.test(ts)) return 'bad_signature';
  if (Math.abs(now() - Number(ts)) > REPLAY_WINDOW_S) return 'stale_timestamp';

  const url = new URL(req.url);
  const bodyHash = createHash('sha256').update(new Uint8Array(rawBody)).digest('hex');
  const canonical = [req.method, url.host, url.pathname + url.search, ts, bodyHash].join('\n');

  try {
    const key = await crypto.subtle.importKey(
      'raw',
      fromB64(pk),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    const valid = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      fromB64(sig),
      new TextEncoder().encode(canonical),
    );
    return valid ? null : 'bad_signature';
  } catch {
    return 'bad_signature';
  }
}
