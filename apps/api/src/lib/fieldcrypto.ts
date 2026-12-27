import { createHmac, hkdfSync } from 'node:crypto';
import type { Env } from '../types.js';
import { fromB64 } from './bytes.js';

let cachedKey: CryptoKey | undefined;

async function aesKey(env: Env): Promise<CryptoKey> {
  cachedKey ??= await crypto.subtle.importKey(
    'raw',
    Buffer.from(env.ENCRYPTION_KEY, 'hex'),
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt'],
  );
  return cachedKey;
}

export async function encryptField(env: Env, plaintext: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    await aesKey(env),
    new TextEncoder().encode(plaintext),
  );
  return Buffer.concat([iv, new Uint8Array(ct)]).toString('base64');
}

export async function decryptField(env: Env, stored: string): Promise<string> {
  const blob = fromB64(stored);
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: blob.subarray(0, 12) },
    await aesKey(env),
    blob.subarray(12),
  );
  return new TextDecoder().decode(pt);
}

export function tokenHmacHex(env: Env, tokenHex: string): string {
  const secret = Buffer.from(env.ENCRYPTION_KEY, 'hex');
  const key = hkdfSync('sha256', secret, '', 'notifi/apns-token-hmac/v1', 32);
  return createHmac('sha256', new Uint8Array(key)).update(tokenHex).digest('hex');
}
