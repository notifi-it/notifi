import { PROVIDER_TOKEN_TTL_S, type ProviderToken } from '../apnstoken.js';
import type { Env } from '../types.js';
import { decryptField } from './fieldcrypto.js';

const RETRY_DELAY_MS = 500;

let held: ProviderToken | undefined;

async function providerToken(
  env: Env,
  nowS: number,
  newerThan = nowS - PROVIDER_TOKEN_TTL_S,
): Promise<ProviderToken> {
  if (!held || held.mintedAt <= newerThan) {
    held = await env.APNS_TOKEN.getByName('provider').current(nowS, newerThan);
  }
  return held;
}

async function reply(res: Response): Promise<{ reason?: string; timestamp?: number } | null> {
  return res.json<{ reason?: string; timestamp?: number }>().catch(() => null);
}

export async function push(
  env: Env,
  device: { device_id: number; apns_token: string },
  payload: object,
  expiresAt: number,
  nowS: number,
  collapseId: string,
): Promise<boolean> {
  if (device.apns_token === '') return false;
  const { device_id } = device;

  let tokenHex: string;
  try {
    tokenHex = await decryptField(env, device.apns_token);
  } catch (err) {
    console.error('apns.decrypt_failed', err, { device_id });
    return false;
  }

  const attempt = async (failure: string): Promise<Response | null> => {
    try {
      return await fetch(`${env.APNS_HOST}/3/device/${tokenHex}`, {
        method: 'POST',
        headers: {
          authorization: `bearer ${(await providerToken(env, nowS)).jwt}`,
          'apns-topic': env.APNS_TOPIC,
          'apns-push-type': 'alert',
          'apns-priority': '10',
          'apns-expiration': String(expiresAt),
          'apns-collapse-id': collapseId,
        },
        body: JSON.stringify(payload),
      });
    } catch (err) {
      console.error(failure, err, { host: env.APNS_HOST, device_id });
      return null;
    }
  };

  let res = await attempt('apns.fetch_failed');
  let reason: string | undefined;

  if (res?.status === 403) {
    reason = (await reply(res))?.reason;
    if (reason === 'ExpiredProviderToken') {
      await providerToken(env, nowS, held?.mintedAt);
      res = await attempt('apns.retry_failed');
    }
  }

  if (res?.status === 429) {
    reason = (await reply(res))?.reason;
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    res = await attempt('apns.retry_failed');
  }

  if (!res) return false;
  if (res.status === 200) return true;

  if (res.status === 410) {
    const timestamp = (await reply(res))?.timestamp;
    if (timestamp) {
      await env.DB.prepare('DELETE FROM devices WHERE id = ? AND last_seen_at < ?')
        .bind(device_id, Math.floor(timestamp / 1000))
        .run();
    }
    return false;
  }

  reason ??= (await reply(res))?.reason ?? 'none';
  console.error('apns.non_200', { status: res.status, reason, host: env.APNS_HOST, device_id });
  return false;
}
