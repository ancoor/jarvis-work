/**
 * Integration account endpoints (Phase 5, spec Module 07): the owner's connections
 * to apps like Gmail and Slack, several per app, each work or personal. Thin: rules
 * live in @jarvis/tool-gateway's AccountService. No credentials are handled here.
 */
import { AccountError, INTEGRATION_APPS } from '@jarvis/tool-gateway';
import { SignInError } from '../signin.ts';
import { HttpError, requireString, type App } from '../http.ts';
import type { Services } from '../services.ts';
import { ownerId } from './settings.ts';

export function registerIntegrations(app: App, s: Services): void {
  const accounts = () => {
    if (!s.accounts) throw new HttpError(503, 'integrations_unavailable', 'Integrations need the database.');
    return s.accounts;
  };
  const guard = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof AccountError) throw new HttpError(e.status, 'account_error', e.message);
      if (e instanceof SignInError) throw new HttpError(e.status, 'sign_in_error', e.message);
      throw e;
    }
  };

  app.get('/api/v1/integrations/apps', async () => INTEGRATION_APPS);
  app.get('/api/v1/integrations/accounts', async () => guard(async () => accounts().list(await ownerId(s))));

  app.post('/api/v1/integrations/accounts', async (ctx, res) => {
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    const input = {
      app: requireString(b['app'], 'app'),
      label: typeof b['label'] === 'string' ? b['label'] : '',
      kind: b['kind'] as 'work' | 'personal',
      ...(b['workspaceIds'] !== undefined ? { workspaceIds: b['workspaceIds'] as string[] } : {}),
    };
    const out = await guard(async () => accounts().create(await ownerId(s), input));
    res.status(201);
    return out;
  });

  app.patch('/api/v1/integrations/accounts/:id', async (ctx) => {
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    const patch = {
      ...(b['label'] !== undefined ? { label: b['label'] as string } : {}),
      ...(b['enabled'] !== undefined ? { enabled: b['enabled'] as boolean } : {}),
      ...(b['kind'] !== undefined ? { kind: b['kind'] as 'work' | 'personal' } : {}),
      ...(b['workspaceIds'] !== undefined ? { workspaceIds: b['workspaceIds'] as string[] | null } : {}),
    };
    await guard(async () => accounts().update(await ownerId(s), ctx.params['id']!, patch));
    return { ok: true };
  });

  // Google sign-in: the owner's own OAuth client, then one-click sign-in per account.
  app.get('/api/v1/integrations/google/client', async () => {
    if (!s.signIn) throw new HttpError(503, 'integrations_unavailable', 'Sign-in needs the database.');
    return guard(async () => s.signIn!.googleClient(await ownerId(s)));
  });
  app.put('/api/v1/integrations/google/client', async (ctx) => {
    if (!s.signIn) throw new HttpError(503, 'integrations_unavailable', 'Sign-in needs the database.');
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    const clientId = requireString(b['clientId'], 'clientId');
    const clientSecret = requireString(b['clientSecret'], 'clientSecret');
    await guard(async () => s.signIn!.setGoogleClient(await ownerId(s), clientId, clientSecret));
    return { ok: true };
  });
  // Slack: the owner's Slack app (client id + secret), kept once, then a Connect button per account.
  app.get('/api/v1/integrations/slack/client', async () => {
    if (!s.signIn) throw new HttpError(503, 'integrations_unavailable', 'Sign-in needs the database.');
    return guard(async () => s.signIn!.slackClient(await ownerId(s)));
  });
  app.put('/api/v1/integrations/slack/client', async (ctx) => {
    if (!s.signIn) throw new HttpError(503, 'integrations_unavailable', 'Sign-in needs the database.');
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    await guard(async () => s.signIn!.setSlackClient(await ownerId(s), requireString(b['clientId'], 'clientId'), requireString(b['clientSecret'], 'clientSecret')));
    return { ok: true };
  });
  // GitHub: the Client ID of the owner's OAuth app (device flow, no secret), then one button per account.
  app.get('/api/v1/integrations/github/client', async () => {
    if (!s.signIn) throw new HttpError(503, 'integrations_unavailable', 'Sign-in needs the database.');
    return guard(async () => s.signIn!.githubClient(await ownerId(s)));
  });
  app.put('/api/v1/integrations/github/client', async (ctx) => {
    if (!s.signIn) throw new HttpError(503, 'integrations_unavailable', 'Sign-in needs the database.');
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    await guard(async () => s.signIn!.setGithubClient(await ownerId(s), requireString(b['clientId'], 'clientId')));
    return { ok: true };
  });
  app.post('/api/v1/integrations/accounts/:id/signin', async (ctx) => {
    if (!s.signIn) throw new HttpError(503, 'integrations_unavailable', 'Sign-in needs the database.');
    return guard(async () => s.signIn!.start(await ownerId(s), ctx.params['id']!));
  });

  /** Connect a GitHub account through the browser with this computer's Git Credential Manager. Waits for the sign-in; dropping the request cancels it. */
  app.post('/api/v1/integrations/accounts/:id/signin-browser', async (ctx) => {
    if (!s.signIn) throw new HttpError(503, 'integrations_unavailable', 'Sign-in needs the database.');
    return guard(async () => s.signIn!.startGithubBrowser(await ownerId(s), ctx.params['id']!, ctx.signal));
  });

  app.put('/api/v1/integrations/accounts/:id/token', async (ctx) => {
    if (!s.signIn) throw new HttpError(503, 'integrations_unavailable', 'Sign-in needs the database.');
    const token = requireString(((ctx.body ?? {}) as Record<string, unknown>)['token'], 'token');
    await guard(async () => s.signIn!.connectSlackToken(await ownerId(s), ctx.params['id']!, token));
    return { ok: true };
  });

  app.delete('/api/v1/integrations/accounts/:id', async (ctx) => {
    await guard(async () => accounts().remove(await ownerId(s), ctx.params['id']!));
    return { ok: true };
  });
}
