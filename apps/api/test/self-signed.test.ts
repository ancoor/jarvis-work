import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer, request } from 'node:https';
import { X509Certificate } from 'node:crypto';
import { selfSignedLocalhost } from '../src/self-signed.ts';

test('the certificate parses as X.509, names localhost, is valid now, and verifies against itself', () => {
  const { cert } = selfSignedLocalhost();
  const x = new X509Certificate(cert);
  assert.equal(x.subject, 'CN=localhost');
  assert.match(x.subjectAltName ?? '', /DNS:localhost/);
  assert.match(x.subjectAltName ?? '', /IP Address:127\.0\.0\.1/);
  assert.ok(new Date(x.validFrom) < new Date() && new Date(x.validTo) > new Date());
  assert.equal(x.verify(x.publicKey), true, 'signed by its own key');
  assert.notEqual(selfSignedLocalhost().cert, cert, 'a new one each time');
});

test('an https server using it can be reached by a client that trusts that certificate, and by name localhost', async () => {
  const { key, cert } = selfSignedLocalhost();
  const server = createServer({ key, cert }, (_req, res) => { res.end('hello'); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const body = await new Promise<string>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', servername: 'localhost', port, path: '/', ca: cert, checkServerIdentity: () => undefined }, (res) => { let s = ''; res.on('data', (d) => { s += d; }); res.on('end', () => resolve(s)); });
    req.on('error', reject);
    req.end();
  });
  assert.equal(body, 'hello');
  server.close();
});
