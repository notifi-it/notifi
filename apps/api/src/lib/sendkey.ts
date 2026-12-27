import { createHash } from 'node:crypto';

const KEY_PREFIX_LENGTH = 'nk_'.length + 4;

export function generateSendKey(): string {
  const random = crypto.getRandomValues(new Uint8Array(32));
  return `nk_${Buffer.from(random).toString('base64url')}`;
}

export function hashKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

export function keyPrefix(key: string): string {
  return key.slice(0, KEY_PREFIX_LENGTH);
}
