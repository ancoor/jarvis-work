/**
 * Phone and browser access. The desktop app switches it on, shows a one-time code, and lists or revokes paired devices.
 * A phone trades the code for its own token (the one public route here) and then uses the app like the desktop does,
 * except that it can never pair or revoke devices itself.
 */
import { HttpError, type App, type RequestContext } from '../http.ts';
import type { Services } from '../services.ts';

const ownerOnly = (ctx: RequestContext): void => {
  if (ctx.viaDevice) throw new HttpError(403, 'owner_only', 'Only the JARVIS desktop app can do this.');
};

export function registerRemote(app: App, s: Services): void {
  const r = s.remote;
  if (!r) return;

  const status = async () => ({
    enabled: await r.access.enabled(),
    /** The fixed local port to publish with Tailscale; the API listens there only while access is on. */
    port: r.port,
    listening: r.listening(),
    webReady: r.webReady,
    devices: await r.access.devices(),
  });

  app.get('/api/v1/remote', async (ctx) => { ownerOnly(ctx); return status(); });

  app.put('/api/v1/remote', async (ctx) => {
    ownerOnly(ctx);
    const on = ((ctx.body ?? {}) as Record<string, unknown>)['enabled'];
    if (typeof on !== 'boolean') throw new HttpError(400, 'bad_request', 'Say whether access should be on or off.');
    await r.access.setEnabled(on);
    try { await r.apply(); } catch (e) {
      await r.access.setEnabled(false);
      throw new HttpError(409, 'port_busy', `Could not open port ${r.port} on this computer (${e instanceof Error ? e.message : String(e)}). Close whatever uses it, or set JARVIS_REMOTE_PORT to another port and restart.`);
    }
    return status();
  });

  app.post('/api/v1/remote/pairing', async (ctx) => {
    ownerOnly(ctx);
    if (!(await r.access.enabled())) throw new HttpError(409, 'remote_off', 'Switch phone access on first.');
    return r.access.newPairing();
  });

  app.delete('/api/v1/remote/devices/:id', async (ctx) => {
    ownerOnly(ctx);
    if (!(await r.access.revoke(ctx.params['id']!))) throw new HttpError(404, 'not_found', 'No such device.');
  });

  // Public: the code is the credential. Wrong guesses are limited inside RemoteAccess.
  app.post('/api/v1/remote/pair', async (ctx) => {
    if (!(await r.access.enabled())) throw new HttpError(409, 'remote_off', 'Phone access is switched off on the computer.');
    const body = (ctx.body ?? {}) as Record<string, unknown>;
    const out = await r.access.pair(String(body['code'] ?? ''), String(body['name'] ?? ''));
    if (!out.ok) {
      if (out.reason === 'locked') throw new HttpError(429, 'too_many_tries', `Too many wrong codes. Try again in ${out.retryInSeconds ?? 60} seconds.`);
      throw new HttpError(400, 'invalid_code', 'That code is wrong or has run out. Make a new one on the computer.');
    }
    return { token: out.token, deviceId: out.id };
  });
}
