// The backend's business rules, against a throwaway local Worker: its own D1,
// its own port, and a fake APNs that records every push and can be told to
// refuse one. /send's own responses are check-send's job; the site is
// check-site's.
import { Aes256Gcm, CipherSuite, DhkemP256HkdfSha256, HkdfSha256 } from '@hpke/core';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, webcrypto } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { subtle } = webcrypto;
const suite = new CipherSuite({
  kem: new DhkemP256HkdfSha256(),
  kdf: new HkdfSha256(),
  aead: new Aes256Gcm(),
});
const bytes = (s) => new TextEncoder().encode(s);
const b64 = (buf) => Buffer.from(buf).toString('base64');

const pushes = [];
const refusals = [];
const apns = createServer(async (req, res) => {
  const body = Buffer.concat(await req.toArray());
  pushes.push({ headers: req.headers, size: body.length, ...JSON.parse(body) });
  const { status = 200, ...reply } = refusals.shift() ?? {};
  res.writeHead(status).end(JSON.stringify(reply));
}).listen(0, '127.0.0.1');
await once(apns, 'listening');

async function freePort() {
  const server = createServer().listen(0);
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((done) => server.close(done));
  return String(port);
}
const port = await freePort();
const host = `localhost:${port}`;

const state = mkdtempSync(join(tmpdir(), 'notifi-check-backend-'));
const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).replaceAll('\n', '\\n');
writeFileSync(
  join(state, 'env'),
  `ENCRYPTION_KEY=${'ab'.repeat(32)}\nAPNS_TEAM_ID=team\nAPNS_KEY_ID=key\nAPNS_PRIVATE_KEY="${pem}"\n` +
    `APNS_HOST=http://127.0.0.1:${apns.address().port}\n`,
);
const wrangler = (...args) =>
  execFileSync('node_modules/.bin/wrangler', [...args, '--local', '--persist-to', state], { stdio: 'pipe' });
wrangler('d1', 'migrations', 'apply', 'notifi-prod');
const worker = spawn(
  'node_modules/.bin/wrangler',
  ['dev', '--port', port, '--inspector-port', await freePort(), '--host', host]
    .concat('--persist-to', state, '--env-file', join(state, 'env')),
  { stdio: ['ignore', 'pipe', 'pipe'], detached: true },
);
let log = '';
for (const stream of [worker.stdout, worker.stderr]) stream.on('data', (d) => (log += d));

async function newDevice() {
  const signing = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const sealing = await suite.kem.generateKeyPair();
  const publicKey = b64(await subtle.exportKey('raw', signing.publicKey));
  const encryptionKey = b64(await suite.kem.serializePublicKey(sealing.publicKey));

  async function sign(method, path, raw = '', skew = 0) {
    const ts = String(Math.floor(Date.now() / 1000) + skew);
    const hash = createHash('sha256').update(raw).digest('hex');
    const signature = await subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      signing.privateKey,
      bytes([method, host, path, ts, hash].join('\n')),
    );
    return {
      'X-Notifi-Public-Key': publicKey,
      'X-Notifi-Timestamp': ts,
      'X-Notifi-Signature': b64(signature),
    };
  }
  async function call(method, path, body, headers) {
    const raw = body && JSON.stringify(body);
    return request(method, path, raw, headers ?? (await sign(method, path, raw)));
  }
  return {
    sign,
    call,
    register: (token) =>
      call('POST', '/devices', {
        public_key: publicKey,
        encryption_public_key: encryptionKey,
        apns_token: token,
        platform: 'ios',
        app_version: '1',
      }),
    async open(info, sealed) {
      const blob = new Uint8Array(Buffer.from(sealed, 'base64'));
      const ctx = await suite.createRecipientContext({
        recipientKey: sealing.privateKey,
        enc: blob.slice(0, 65).buffer,
        info: bytes(info),
      });
      return JSON.parse(new TextDecoder().decode(await ctx.open(blob.slice(65).buffer)));
    },
  };
}

async function request(method, path, body, headers) {
  const res = await fetch(`http://${host}${path}`, { method, body, headers });
  const text = await res.text();
  return { status: res.status, body: text && JSON.parse(text) };
}
const send = (key, fields) =>
  request('POST', '/send', JSON.stringify({ key, title: 'Hi', ...fields }), {
    'Content-Type': 'application/json',
  });
const refused = (res, status, code) => assert.deepEqual([res.status, res.body.error?.code], [status, code]);

async function run() {
  const phone = await newDevice();

  refused(await phone.call('GET', '/history'), 401, 'unknown_device');
  refused(await phone.call('GET', '/history', undefined, await phone.sign('GET', '/keys')), 401, 'bad_signature');
  refused(await phone.call('GET', '/history', undefined, await phone.sign('GET', '/history', '', -61)), 401, 'stale_timestamp');
  assert.equal((await phone.register('aa')).body.strict_send, 0);

  const { id, key } = (await phone.call('POST', '/keys', { name: 'CI' })).body;
  const [listed] = (await phone.call('GET', '/keys')).body.keys;
  assert.deepEqual(await phone.open('key_meta', listed.meta_sealed), { id, name: 'CI', prefix: key.slice(0, 7) });

  const fields = { message: 'm', link: 'https://a.b/c', image: 'https://a.b/i.png', occurred_at: 1e12 };
  assert.equal((await send(key, fields)).status, 202);
  let [stored] = (await phone.call('GET', '/history')).body.messages;
  assert.deepEqual(await phone.open('content', stored.content_sealed), {
    title: 'Hi',
    ...fields,
    key_id: id,
    created_at: stored.created_at,
    is_critical: false,
  });
  assert.deepEqual(pushes[0].notifi, { id: 1, sealed: stored.content_sealed });
  assert.equal(pushes[0].aps['interruption-level'], undefined);

  assert.equal((await phone.call('PATCH', `/keys/${id}`, { is_critical: true })).status, 204);
  await send(key, { ...fields, is_critical: true, message: 'x'.repeat(5000) });
  assert.equal(pushes[1].aps['interruption-level'], 'time-sensitive');
  const preview = await phone.open('content', pushes[1].notifi.sealed);
  assert.deepEqual([preview.message.length, preview.link, preview.image], [1000, undefined, fields.image]);
  await send(key, { ...fields, is_critical: true, title: '\u0001'.repeat(200), message: '\u0001'.repeat(5000) });
  const minimal = await phone.open('content', pushes[2].notifi.sealed);
  assert.deepEqual([minimal.message.length, minimal.link, minimal.image], [200, undefined, undefined]);
  assert.ok(pushes[2].size <= 4000);

  const ids = async (query) => (await phone.call('GET', `/history${query}`)).body.messages.map((m) => m.id);
  assert.deepEqual(await ids('?ack=99'), [1, 2, 3]);
  assert.deepEqual(await ids('?ack=2'), [3]);
  wrangler('d1', 'execute', 'notifi-prod', '--command', 'UPDATE messages SET expires_at = 1');
  await fetch(`http://${host}/cdn-cgi/handler/scheduled`);
  assert.deepEqual(await ids(''), []);

  const socket = new WebSocket(`ws://${host}/socket`, { headers: await phone.sign('GET', '/socket') });
  await once(socket, 'open');
  const frame = once(socket, 'message');
  await send(key);
  assert.deepEqual(JSON.parse((await frame)[0].data), { type: 'message', latest_id: 4, pushed: true });
  socket.close();

  for (const refusal of [{ status: 403, reason: 'ExpiredProviderToken' }, { status: 429 }]) {
    refusals.push(refusal);
    const before = pushes.length;
    await send(key);
    assert.equal(pushes.length, before + 2);
    const [first, second] = pushes.slice(-2).map((p) => p.headers.authorization);
    assert.equal(first === second, refusal.status === 429);
  }

  assert.equal((await phone.call('PATCH', '/devices/settings', { strict_send: true })).status, 204);
  refused(await send(key, { title: 'x'.repeat(201) }), 422, 'invalid_content');

  for (let n = 2; n <= 5; n++) assert.equal((await phone.call('POST', '/keys', { name: 'k' })).status, 200);
  refused(await phone.call('POST', '/keys', { name: 'k' }), 400, 'invalid_request');

  const other = await newDevice();
  await other.register('aa');
  refused(await other.call('DELETE', `/keys/${id}`), 404, 'not_found');
  const before = pushes.length;
  assert.equal((await send(key)).status, 202);
  assert.equal(pushes.length, before);

  assert.equal((await phone.call('DELETE', `/keys/${id}`)).status, 204);
  refused(await phone.call('DELETE', `/keys/${id}`), 404, 'not_found');
  refused(await send(key), 401, 'unknown_key');

  const { key: otherKey } = (await other.call('POST', '/keys', { name: 'k' })).body;
  refusals.push({ status: 410, timestamp: (Date.now() / 1000 + 60) * 1000 });
  await send(otherKey);
  refused(await other.call('GET', '/keys'), 401, 'unknown_device');
}

try {
  for (let i = 0; !log.includes('Ready on'); i++) {
    if (i === 300 || worker.exitCode !== null) throw new Error('The Worker did not start.');
    await new Promise((done) => setTimeout(done, 100));
  }
  await run();
  console.log('Backend checks passed.');
} catch (err) {
  console.error(log);
  console.error(err);
  process.exitCode = 1;
} finally {
  if (worker.exitCode === null) {
    process.kill(-worker.pid);
    await once(worker, 'exit');
  }
  apns.closeAllConnections();
  apns.close();
  rmSync(state, { recursive: true, force: true });
}
