/**
 * Voice readiness comes from the sidecar's GET /voice/probe (spec Module 04,
 * 5.8.2), not an env flag. Fail closed: if the sidecar can't be asked, voice is
 * reported unavailable (and gated in coverage) rather than assumed.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createVoiceProbe } from '../src/voice-probe.ts';

function fakeFetch(respond: () => Response | Promise<Response>) {
  const calls: { url: string; auth?: string }[] = [];
  const f: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const auth = (init?.headers as Record<string, string> | undefined)?.['authorization'];
    calls.push({ url, ...(auth ? { auth } : {}) });
    return respond();
  };
  return { f, calls };
}
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

describe('createVoiceProbe', () => {
  it('is ready when the sidecar reports the voice stack available, asking with the sidecar token', async () => {
    const { f, calls } = fakeFetch(() => json({ available: true, missing: [] }));
    const probe = createVoiceProbe({ url: 'http://127.0.0.1:8900/', token: 'tok', fetch: f });
    assert.equal(await probe(), true);
    assert.deepEqual(calls, [{ url: 'http://127.0.0.1:8900/voice/probe', auth: 'Bearer tok' }]);
  });

  it('is not ready when packages are missing', async () => {
    const { f } = fakeFetch(() => json({ available: false, missing: ['pipecat-ai', 'faster-whisper'] }));
    assert.equal(await createVoiceProbe({ url: 'http://127.0.0.1:8900', fetch: f })(), false);
  });

  it('fails closed on a network error, a bad status, or a malformed body', async () => {
    const down = fakeFetch(() => { throw new TypeError('fetch failed'); });
    assert.equal(await createVoiceProbe({ url: 'http://127.0.0.1:8900', fetch: down.f })(), false);
    const unauthorized = fakeFetch(() => json({ detail: 'unauthorized' }, 401));
    assert.equal(await createVoiceProbe({ url: 'http://127.0.0.1:8900', fetch: unauthorized.f })(), false);
    const weird = fakeFetch(() => json({ available: 'yes' }));
    assert.equal(await createVoiceProbe({ url: 'http://127.0.0.1:8900', fetch: weird.f })(), false);
  });

  it('caches the answer for the TTL, then asks again', async () => {
    let now = 1_000;
    let available = false;
    const { f, calls } = fakeFetch(() => json({ available, missing: [] }));
    const probe = createVoiceProbe({ url: 'http://127.0.0.1:8900', fetch: f, ttlMs: 30_000, now: () => now });
    assert.equal(await probe(), false);
    available = true;
    now += 10_000;
    assert.equal(await probe(), false, 'still cached');
    assert.equal(calls.length, 1);
    now += 25_000;
    assert.equal(await probe(), true, 're-probed after the TTL (e.g. the voice extra was just installed)');
    assert.equal(calls.length, 2);
  });
});
