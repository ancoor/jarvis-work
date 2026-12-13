/**
 * A throwaway self-signed certificate for localhost, made with only node:crypto (no openssl needed). Slack only
 * redirects to https addresses, so the sign-in callback listens on https://localhost with this certificate. The
 * browser warns once that it is not from a known authority; that is expected for a certificate made on your own
 * computer, and the page it protects only ever receives Slack's one-time sign-in code.
 */
import { createSign, generateKeyPairSync, randomBytes } from 'node:crypto';

const der = (tag: number, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  const len = body.length < 128 ? Buffer.from([body.length]) : body.length < 256 ? Buffer.from([0x81, body.length]) : Buffer.from([0x82, body.length >> 8, body.length & 0xff]);
  return Buffer.concat([Buffer.from([tag]), len, body]);
};
const seq = (...p: Buffer[]) => der(0x30, ...p);
const set = (...p: Buffer[]) => der(0x31, ...p);
const int = (b: Buffer) => der(0x02, b[0]! & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b);
const bits = (b: Buffer) => der(0x03, Buffer.concat([Buffer.from([0]), b]));
const utf8 = (s: string) => der(0x0c, Buffer.from(s));
const oid = (s: string): Buffer => {
  const n = s.split('.').map(Number);
  const bytes = [n[0]! * 40 + n[1]!];
  for (const v of n.slice(2)) {
    const st = [v & 0x7f];
    let x = v >> 7;
    while (x > 0) { st.unshift((x & 0x7f) | 0x80); x >>= 7; }
    bytes.push(...st);
  }
  return der(0x06, Buffer.from(bytes));
};
const utc = (d: Date): Buffer => der(0x17, Buffer.from(d.toISOString().replace(/^\d\d/, '').replace(/[-:T]/g, '').replace(/\.\d+Z$/, 'Z')));
const pem = (label: string, data: Buffer): string => `-----BEGIN ${label}-----\n${data.toString('base64').replace(/(.{64})/g, '$1\n').trimEnd()}\n-----END ${label}-----\n`;

export function selfSignedLocalhost(now: Date = new Date()): { key: string; cert: string } {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const sigAlg = seq(oid('1.2.840.113549.1.1.11'), der(0x05));
  const name = seq(set(seq(oid('2.5.4.3'), utf8('localhost'))));
  const serial = randomBytes(8);
  serial[0]! &= 0x7f;
  const notBefore = new Date(now.getTime() - 3_600_000);
  const notAfter = new Date(now.getTime() + 365 * 86_400_000);
  const san = seq(oid('2.5.29.17'), der(0x04, seq(der(0x82, Buffer.from('localhost')), der(0x87, Buffer.from([127, 0, 0, 1])))));
  const tbs = seq(
    der(0xa0, int(Buffer.from([2]))), int(serial), sigAlg, name,
    seq(utc(notBefore), utc(notAfter)), name,
    publicKey.export({ type: 'spki', format: 'der' }),
    der(0xa3, seq(san)),
  );
  const signature = createSign('sha256').update(tbs).sign(privateKey);
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, cert: pem('CERTIFICATE', seq(tbs, sigAlg, bits(signature))) };
}
