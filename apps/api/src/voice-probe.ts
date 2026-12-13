/**
 * Voice readiness from the ML sidecar's GET /voice/probe (spec Module 04, 5.8.2).
 * Coverage asks this instead of trusting a static env flag, so installing the
 * voice extra (or the sidecar going down) shows up without a restart. Fails
 * closed: anything but a clear `available: true` means "not ready".
 */
export interface VoiceProbeOptions {
  /** Sidecar base URL, e.g. http://127.0.0.1:8900 */
  url: string;
  token?: string;
  fetch?: typeof fetch;
  /** How long an answer is reused. Default 30 s. */
  ttlMs?: number;
  /** Per-probe timeout. Default 2 s. */
  timeoutMs?: number;
  now?: () => number;
}

export type VoiceProbe = () => Promise<boolean>;

export function createVoiceProbe(opts: VoiceProbeOptions): VoiceProbe {
  const doFetch = opts.fetch ?? globalThis.fetch;
  const ttl = opts.ttlMs ?? 30_000;
  const timeout = opts.timeoutMs ?? 2_000;
  const now = opts.now ?? Date.now;
  const endpoint = new URL('voice/probe', opts.url.endsWith('/') ? opts.url : `${opts.url}/`).href;
  let cached: { at: number; ready: boolean } | undefined;

  return async () => {
    if (cached && now() - cached.at < ttl) return cached.ready;
    let ready = false;
    try {
      const res = await doFetch(endpoint, {
        headers: opts.token ? { authorization: `Bearer ${opts.token}` } : {},
        signal: AbortSignal.timeout(timeout),
      });
      if (res.ok) {
        const body = (await res.json()) as { available?: unknown };
        ready = body.available === true;
      }
    } catch {
      ready = false;
    }
    cached = { at: now(), ready };
    return ready;
  };
}
