import { DurableObject } from 'cloudflare:workers';
import { fromB64 } from './lib/bytes.js';
import type { Env } from './types.js';

export const PROVIDER_TOKEN_TTL_S = 50 * 60;

export interface ProviderToken {
  jwt: string;
  mintedAt: number;
}

async function mint(env: Env, nowS: number): Promise<ProviderToken> {
  const input = [
    { alg: 'ES256', kid: env.APNS_KEY_ID },
    { iss: env.APNS_TEAM_ID, iat: nowS },
  ]
    .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
    .join('.');
  const key = await crypto.subtle.importKey(
    'pkcs8',
    fromB64(env.APNS_PRIVATE_KEY.replace(/-----[^-]+-----|\s+/g, '')),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    new TextEncoder().encode(input),
  );
  return { jwt: `${input}.${Buffer.from(sig).toString('base64url')}`, mintedAt: nowS };
}

export class ApnsToken extends DurableObject<Env> {
  async current(nowS: number, newerThan = nowS - PROVIDER_TOKEN_TTL_S): Promise<ProviderToken> {
    const held = await this.ctx.storage.get<ProviderToken>('token');
    if (held && held.mintedAt > newerThan) return held;

    const minted = await mint(this.env, nowS);
    await this.ctx.storage.put('token', minted);
    return minted;
  }
}
