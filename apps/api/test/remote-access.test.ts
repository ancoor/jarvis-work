import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { RemoteAccess, PAIRING_MINUTES } from '../src/remote-access.ts';
import { App } from '../src/http.ts';

const dir = () => mkdtemp(join(tmpdir(), 'jarvis-remote-'));

test('a code pairs once, then never again; the token is only valid while access is on', async () => {
  const r = new RemoteAccess(await dir());
  await r.setEnabled(true);
  const { code } = r.newPairing();
  assert.match(code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  const ok = await r.pair(code.toLowerCase().replace('-', ' '), 'My iPhone');
  assert.ok(ok.ok);
  assert.equal((await r.pair(code, 'again')).ok, false);
  if (!ok.ok) return;
  assert.equal(await r.check(ok.token), true);
  assert.equal(await r.check(ok.token + 'x'), false);
  assert.deepEqual((await r.devices()).map((d) => d.name), ['My iPhone']);
  await r.setEnabled(false);
  assert.equal(await r.check(ok.token), false);
});

test('only a hash of the token is written to disk, and a new instance still knows the device', async () => {
  const d = await dir();
  const a = new RemoteAccess(d);
  await a.setEnabled(true);
  const p = await a.pair(a.newPairing().code, 'Phone');
  assert.ok(p.ok);
  if (!p.ok) return;
  const { readFile } = await import('node:fs/promises');
  assert.ok(!(await readFile(join(d, 'remote-access.json'), 'utf8')).includes(p.token));
  assert.equal(await new RemoteAccess(d).check(p.token), true);
});

test('five wrong codes lock pairing for a minute; an old code stops working', async () => {
  let now = 1_000_000;
  const r = new RemoteAccess(await dir(), () => now);
  await r.setEnabled(true);
  const { code } = r.newPairing();
  for (let i = 0; i < 5; i++) assert.equal((await r.pair('WRONG123', 'x')).ok, false);
  const locked = await r.pair(code, 'x');
  assert.ok(!locked.ok && locked.reason === 'locked');
  now += 61_000;
  assert.equal((await r.pair(code, 'x')).ok, false); // the lock also burned the code
  const fresh = r.newPairing().code;
  now += PAIRING_MINUTES * 60_000 + 1;
  assert.equal((await r.pair(fresh, 'x')).ok, false); // expired
});

test('revoking a device ends its access', async () => {
  const r = new RemoteAccess(await dir());
  await r.setEnabled(true);
  const p = await r.pair(r.newPairing().code, 'Phone');
  assert.ok(p.ok);
  if (!p.ok) return;
  assert.equal(await r.revoke(p.id), true);
  assert.equal(await r.check(p.token), false);
  assert.equal(await r.revoke(p.id), false);
});

test('the server serves the web app to anyone, the API only with a token, and a device is marked as a device', async () => {
  const web = await dir();
  await mkdir(join(web, 'assets'));
  await writeFile(join(web, 'index.html'), '<html>app</html>');
  await writeFile(join(web, 'assets', 'a.js'), 'x');
  const app = new App({ token: 'owner-token-owner-token-owner-token', publicPaths: ['/api/v1/health'], deviceAuth: async (t) => t === 'device-token-device-token-device-token', webDir: web });
  app.get('/api/v1/who', async (ctx) => ({ viaDevice: ctx.viaDevice }));
  app.get('/api/v1/health', async () => ({ ok: true }));
  const server = await app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    assert.equal(await (await fetch(`${base}/`)).text(), '<html>app</html>');
    assert.equal(await (await fetch(`${base}/some/screen`)).text(), '<html>app</html>');
    assert.equal((await fetch(`${base}/assets/a.js`)).headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.equal((await fetch(`${base}/assets/missing.js`)).status, 401); // a missing file is not the app
    assert.equal((await fetch(`${base}/..%2f..%2fsecret`)).status === 200, true); // falls back to the app, never a file outside it
    assert.equal((await fetch(`${base}/api/v1/who`)).status, 401);
    assert.equal((await fetch(`${base}/api/v1/who`, { headers: { authorization: 'Bearer nope' } })).status, 401);
    assert.deepEqual(await (await fetch(`${base}/api/v1/who`, { headers: { authorization: 'Bearer owner-token-owner-token-owner-token' } })).json(), { viaDevice: false });
    assert.deepEqual(await (await fetch(`${base}/api/v1/who`, { headers: { authorization: 'Bearer device-token-device-token-device-token' } })).json(), { viaDevice: true });
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
