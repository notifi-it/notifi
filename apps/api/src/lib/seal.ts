import { Aes256Gcm, CipherSuite, DhkemP256HkdfSha256, HkdfSha256 } from '@hpke/core';
import { fromB64 } from './bytes.js';

const suite = new CipherSuite({
  kem: new DhkemP256HkdfSha256(),
  kdf: new HkdfSha256(),
  aead: new Aes256Gcm(),
});

export async function seal(
  recipientPublicKeyB64: string,
  info: 'content' | 'key_meta',
  plaintext: object,
): Promise<string> {
  const ctx = await suite.createSenderContext({
    recipientPublicKey: await suite.kem.deserializePublicKey(
      fromB64(recipientPublicKeyB64).buffer as ArrayBuffer,
    ),
    info: new TextEncoder().encode(info),
  });
  const ct = await ctx.seal(new TextEncoder().encode(JSON.stringify(plaintext)));
  return Buffer.concat([new Uint8Array(ctx.enc), new Uint8Array(ct)]).toString('base64');
}
