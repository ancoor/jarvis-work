/** The real PocketClient: the sidecar's token-authed HTTP endpoints for the long jobs (install, download, cancel, remove). */
import { normalizeStatus, type PocketClient, type PocketStatus } from './pocket-status.ts';

type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/** Words for a failed call: the server's own message when it sent one, never a raw JSON blob. */
export function errorText(status: number, body: string): string {
  try {
    const j = JSON.parse(body) as { detail?: unknown; message?: unknown; error?: unknown };
    const m = [j.message, j.error, j.detail].find((x) => typeof x === 'string' && x);
    if (typeof m === 'string') return m;
  } catch { /* not JSON */ }
  const plain = body.trim();
  if (plain && plain.length < 200 && !plain.startsWith('{') && !plain.startsWith('<')) return plain;
  return status === 401 || status === 403 ? 'JARVIS could not talk to the voice service (not allowed).' : 'The voice service could not do that. Try again.';
}

export function httpPocketClient(base: string, token: string, doFetch: FetchLike = (url, init) => fetch(url, init)): PocketClient {
  const call = async (method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> => {
    const res = await doFetch(`${base}/voice/pocket/${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(errorText(res.status, text));
    if (!text.trim()) return null; // 204 and empty bodies are fine
    try { return JSON.parse(text); } catch { return null; }
  };
  return {
    async status(): Promise<PocketStatus | null> { return normalizeStatus(await call('GET', 'status')); },
    async install() { await call('POST', 'install'); },
    async download(model, voice) { await call('POST', 'download', { model, voice }); },
    async cancel() { await call('POST', 'cancel'); },
    async remove() {
      const r = await call('POST', 'remove') as { freed_mb?: unknown; freedMb?: unknown } | null;
      const mb = r?.freedMb ?? r?.freed_mb;
      return { freedMb: typeof mb === 'number' ? mb : undefined };
    },
  };
}
