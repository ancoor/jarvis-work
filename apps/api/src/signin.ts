/**
 * Sign-in for integration accounts (Phase 5, P5-03): Google OAuth with PKCE and a
 * loopback redirect. The owner brings their own Google OAuth client (id + secret,
 * stored encrypted); JARVIS starts a one-shot local listener, opens the browser,
 * exchanges the code, and keeps only the refresh token (encrypted). Nothing is
 * logged, and the callback is accepted only with the state we generated.
 */
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { selfSignedLocalhost } from './self-signed.ts';
import type { Server } from 'node:http';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { EnvelopeSecretStore, type MasterKeyProvider } from '@jarvis/secrets';
import { PgSecretRepository, type Database } from '@jarvis/database';
import { githubTokenViaGit } from './github-browser.ts';
import { GOOGLE_SCOPES, SLACK_REDIRECT_PORT, pollDeviceFlow, startDeviceFlow, verifyGithubToken, buildSlackAuthUrl, exchangeSlackCode, missingSlackScopes, verifySlackToken, buildGoogleAuthUrl, createPkce, exchangeGoogleCode, missingScopeMessage, parseOAuthCallback, refreshGoogleToken } from '@jarvis/tool-gateway';
import type { AccountService } from '@jarvis/tool-gateway';

export class SignInError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'SignInError';
    this.status = status;
  }
}

const TIMEOUT_MS = 5 * 60_000;

/** Opens a URL in the default browser. */
export function openInBrowser(url: string): void {
  const [cmd, args]: [string, string[]] =
    process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin' ? ['open', [url]]
    : ['xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true }).on('error', () => {}).unref();
}

const PAGE = (title: string, body: string) =>
  `<!doctype html><meta charset="utf-8"><title>JARVIS</title><body style="font-family:system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem"><h2>${title}</h2><p>${body}</p></body>`;

export class SignInService {
  readonly #db: Database;
  readonly #master: MasterKeyProvider;
  readonly #accounts: AccountService;
  readonly #open: (url: string) => void;
  readonly #fetch: typeof fetch;
  readonly #inFlight = new Map<string, Server>();

  readonly #slackPort: number;
  readonly #githubPollMs: number | undefined;
  readonly #polls = new Map<string, NodeJS.Timeout>();

  constructor(opts: { db: Database; master: MasterKeyProvider; accounts: AccountService; open?: (url: string) => void; fetch?: typeof fetch; slackPort?: number; githubPollMs?: number }) {
    this.#slackPort = opts.slackPort ?? SLACK_REDIRECT_PORT;
    this.#githubPollMs = opts.githubPollMs;
    this.#db = opts.db;
    this.#master = opts.master;
    this.#accounts = opts.accounts;
    this.#open = opts.open ?? openInBrowser;
    this.#fetch = opts.fetch ?? fetch;
  }

  #store(tx: Parameters<Parameters<Database['withUser']>[1]>[0]): EnvelopeSecretStore {
    return new EnvelopeSecretStore({ masterKey: this.#master, repository: new PgSecretRepository(tx) });
  }

  async googleClient(userId: string): Promise<{ configured: boolean; clientId?: string }> {
    const r = await this.#db.withUser({ userId }, (tx) => tx.query<{ client_id: string }>("SELECT client_id FROM integration_oauth_clients WHERE user_id = $1 AND provider = 'google'", [userId]));
    return r.rows[0] ? { configured: true, clientId: r.rows[0].client_id } : { configured: false };
  }

  async setGoogleClient(userId: string, clientId: string, clientSecret: string): Promise<void> {
    if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(clientId.trim())) throw new SignInError(400, 'That does not look like a Google client ID (it ends in .apps.googleusercontent.com).');
    if (clientSecret.trim().length < 8) throw new SignInError(400, 'The client secret looks too short.');
    await this.#db.withUser({ userId }, async (tx) => {
      const old = await tx.query<{ secret_id: string }>("SELECT secret_id FROM integration_oauth_clients WHERE user_id = $1 AND provider = 'google'", [userId]);
      const store = this.#store(tx);
      const secretId = await store.put({ userId, kind: 'other', label: 'Google OAuth client secret' }, clientSecret.trim());
      await tx.query(
        `INSERT INTO integration_oauth_clients (user_id, provider, client_id, secret_id) VALUES ($1,'google',$2,$3)
         ON CONFLICT (user_id, provider) DO UPDATE SET client_id = EXCLUDED.client_id, secret_id = EXCLUDED.secret_id, updated_at = now()`,
        [userId, clientId.trim(), secretId],
      );
      if (old.rows[0]) await store.delete(old.rows[0].secret_id);
    });
  }

  async slackClient(userId: string): Promise<{ configured: boolean; clientId?: string }> {
    const r = await this.#db.withUser({ userId }, (tx) => tx.query<{ client_id: string }>("SELECT client_id FROM integration_oauth_clients WHERE user_id = $1 AND provider = 'slack'", [userId]));
    return r.rows[0] ? { configured: true, clientId: r.rows[0].client_id } : { configured: false };
  }

  /** The Slack app's client id and secret (Basic Information in the app), kept once; the secret is stored encrypted. */
  async setSlackClient(userId: string, clientId: string, clientSecret: string): Promise<void> {
    if (!/^\d{6,}\.\d{6,}$/.test(clientId.trim())) throw new SignInError(400, 'That does not look like a Slack client ID (two long numbers with a dot between them, from the app\'s Basic Information page).');
    if (!/^[a-f0-9]{20,}$/i.test(clientSecret.trim())) throw new SignInError(400, 'That does not look like a Slack client secret (a long string of letters and digits, from the same page).');
    await this.#db.withUser({ userId }, async (tx) => {
      const old = await tx.query<{ secret_id: string }>("SELECT secret_id FROM integration_oauth_clients WHERE user_id = $1 AND provider = 'slack'", [userId]);
      const store = this.#store(tx);
      const secretId = await store.put({ userId, kind: 'other', label: 'Slack app client secret' }, clientSecret.trim());
      await tx.query(
        `INSERT INTO integration_oauth_clients (user_id, provider, client_id, secret_id) VALUES ($1,'slack',$2,$3)
         ON CONFLICT (user_id, provider) DO UPDATE SET client_id = EXCLUDED.client_id, secret_id = EXCLUDED.secret_id, updated_at = now()`,
        [userId, clientId.trim(), secretId],
      );
      if (old.rows[0]) await store.delete(old.rows[0].secret_id);
    });
  }

  /**
   * Connect Slack with one click: open Slack's consent page, catch the redirect on https://localhost with a certificate made on this
   * computer (the browser warns once), swap the code for the owner's token, check it, store it encrypted.
   */
  async #startSlack(userId: string, accountId: string): Promise<{ authUrl: string; port: number }> {
    const row = (await this.#db.withUser({ userId }, (tx) => tx.query<{ client_id: string; secret_id: string }>("SELECT client_id, secret_id FROM integration_oauth_clients WHERE user_id = $1 AND provider = 'slack'", [userId]))).rows[0];
    if (!row) throw new SignInError(409, 'Add your Slack app\'s client ID and secret first (Connections > Slack app setup).');
    const clientSecret = await this.#db.withUser({ userId }, (tx) => this.#store(tx).get(row.secret_id, { userId }));
    this.#inFlight.get(accountId)?.close();
    const state = randomBytes(24).toString('base64url');
    let finished = false;
    const { key, cert } = selfSignedLocalhost();
    const html = (res: import('node:http').ServerResponse, status: number, title: string, body: string) => res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE(title, body));
    const server = createHttpsServer({ key, cert }, (req, res) => {
      void (async () => {
        const url = req.url ?? '/';
        if (!url.startsWith('/slack')) { res.writeHead(404).end(); return; }
        const parsed = parseOAuthCallback(url, state);
        if (!parsed.ok) { await this.#fail(userId, accountId); html(res, 400, 'Sign-in did not finish', parsed.reason.replace('Google', 'Slack')); done(); return; }
        try {
          const t = await exchangeSlackCode({ clientId: row.client_id, clientSecret, code: parsed.code, fetch: this.#fetch });
          const missing = missingSlackScopes(t.scopes);
          if (missing.length) { await this.#fail(userId, accountId); html(res, 400, 'Permission missing', `Slack did not grant: ${missing.join(', ')}. Create the app from the JARVIS manifest so it asks for them, then connect again.`); done(); return; }
          const who = await verifySlackToken(t.token, this.#fetch);
          await this.#saveSlack(userId, accountId, t.token, `${who.user} @ ${who.team}`);
          html(res, 200, 'Slack is connected', 'You can close this tab and go back to JARVIS.');
        } catch (e) {
          await this.#fail(userId, accountId);
          html(res, 500, 'Sign-in failed', e instanceof Error ? e.message : 'Something went wrong.');
        }
        done();
      })();
    });
    const done = () => { if (finished) return; finished = true; clearTimeout(timer); server.close(); this.#inFlight.delete(accountId); };
    const timer = setTimeout(done, TIMEOUT_MS);
    timer.unref();
    await new Promise<void>((resolve, reject) => {
      server.once('error', (e: NodeJS.ErrnoException) => reject(e.code === 'EADDRINUSE' ? new SignInError(409, `Port ${this.#slackPort} is in use (another sign-in may be open). Close it and try again.`) : e));
      server.listen(this.#slackPort, '127.0.0.1', () => resolve());
    });
    this.#inFlight.set(accountId, server);
    const authUrl = buildSlackAuthUrl({ clientId: row.client_id, state });
    this.#open(authUrl);
    return { authUrl, port: (server.address() as { port: number }).port };
  }

  async githubClient(userId: string): Promise<{ configured: boolean; clientId?: string }> {
    const r = await this.#db.withUser({ userId }, (tx) => tx.query<{ client_id: string }>("SELECT client_id FROM integration_oauth_clients WHERE user_id = $1 AND provider = 'github'", [userId]));
    return r.rows[0] ? { configured: true, clientId: r.rows[0].client_id } : { configured: false };
  }

  /** The Client ID of the owner's GitHub OAuth app (with Device Flow switched on). There is no secret: the device flow does not use one. */
  async setGithubClient(userId: string, clientId: string): Promise<void> {
    if (!/^[A-Za-z0-9._-]{12,40}$/.test(clientId.trim())) throw new SignInError(400, 'That does not look like a GitHub Client ID (about 20 letters and digits, from the OAuth app page, for example Iv1.… or Ov23…).');
    await this.#db.withUser({ userId }, async (tx) => {
      await tx.query(
        `INSERT INTO integration_oauth_clients (user_id, provider, client_id, secret_id) VALUES ($1,'github',$2,NULL)
         ON CONFLICT (user_id, provider) DO UPDATE SET client_id = EXCLUDED.client_id, updated_at = now()`,
        [userId, clientId.trim()],
      );
    });
  }

  /**
   * Connect GitHub with the device flow: GitHub gives a short code, the owner types it on github.com and clicks Authorize, and meanwhile
   * JARVIS checks every few seconds until GitHub hands over a token. The token is checked, then stored encrypted.
   */
  async #startGithub(userId: string, accountId: string): Promise<{ authUrl: string; userCode: string }> {
    const c = await this.githubClient(userId);
    if (!c.configured || !c.clientId) throw new SignInError(409, 'Add your GitHub OAuth app\'s Client ID first (Connections > GitHub).');
    let code;
    try {
      code = await startDeviceFlow(c.clientId, this.#fetch);
    } catch (e) {
      throw new SignInError(400, e instanceof Error ? e.message : 'GitHub would not start the sign-in.');
    }
    clearTimeout(this.#polls.get(accountId));
    const deadline = Date.now() + code.expiresIn * 1000;
    let every = this.#githubPollMs ?? code.interval * 1000;
    const clientId = c.clientId;
    const tick = async (): Promise<void> => {
      this.#polls.delete(accountId);
      try {
        const r = await pollDeviceFlow(clientId, code.deviceCode, this.#fetch);
        if (r.kind === 'token') {
          const who = await verifyGithubToken(r.token, this.#fetch);
          await this.#saveAccessToken(userId, accountId, r.token, 'GitHub token', who.login);
          return;
        }
        if (r.kind === 'denied' || r.kind === 'expired' || Date.now() > deadline) { await this.#fail(userId, accountId); return; }
        if (r.kind === 'slow_down') every += 5000;
        const t = setTimeout(() => { void tick(); }, every);
        t.unref();
        this.#polls.set(accountId, t);
      } catch {
        await this.#fail(userId, accountId);
      }
    };
    const first = setTimeout(() => { void tick(); }, every);
    first.unref();
    this.#polls.set(accountId, first);
    this.#open(code.verificationUri);
    return { authUrl: code.verificationUri, userCode: code.userCode };
  }

  /**
   * Connect a GitHub account by signing in through the browser with this computer's Git Credential Manager: no OAuth app of the owner's is needed.
   * Waits until the sign-in is finished (or cancelled by dropping the request); the token is checked with GitHub, then stored encrypted.
   */
  async startGithubBrowser(userId: string, accountId: string, signal?: AbortSignal): Promise<{ login: string }> {
    const account = (await this.#accounts.list(userId)).find((a) => a.id === accountId);
    if (!account || account.app !== 'github') throw new SignInError(404, 'No such GitHub account.');
    const others = (await this.#accounts.list(userId)).filter((a) => a.app === 'github' && a.id !== accountId && a.externalAccount).map((a) => a.externalAccount!);
    const r = await githubTokenViaGit({ connected: others, ...(signal ? { signal } : {}) });
    if (!r.ok) throw new SignInError(r.code === 'cancelled' ? 499 : 400, r.message);
    let who;
    try {
      who = await verifyGithubToken(r.token, this.#fetch);
    } catch (e) {
      throw new SignInError(400, e instanceof Error ? e.message : 'GitHub did not accept that sign-in.');
    }
    await this.#saveAccessToken(userId, accountId, r.token, 'GitHub token', who.login);
    return { login: who.login };
  }

  /** The stored GitHub token for an account (for listing repositories, pushing and opening pull requests). */
  async githubToken(userId: string, accountId: string): Promise<string> {
    const token = await this.#db.withUser({ userId }, async (tx) => {
      const r = await tx.query<{ secret_id: string }>("SELECT secret_id FROM integration_credentials WHERE account_id = $1 AND role = 'access_token'", [accountId]);
      return r.rows[0] ? this.#store(tx).get(r.rows[0].secret_id, { userId }) : undefined;
    });
    if (!token) throw new SignInError(409, 'This GitHub account is not connected. Connect it in Connections.');
    return token;
  }

  /** Start sign-in for an account: returns once the browser is opened; completion is reported by the account's status. */
  async start(userId: string, accountId: string): Promise<{ authUrl: string; port?: number; userCode?: string }> {
    const account = (await this.#accounts.list(userId)).find((a) => a.id === accountId);
    if (!account) throw new SignInError(404, 'No such account.');
    if (account.app === 'slack') return this.#startSlack(userId, accountId);
    if (account.app === 'github') return this.#startGithub(userId, accountId);
    if (!GOOGLE_SCOPES[account.app]) throw new SignInError(400, `Signing in to ${account.app} is not available yet.`);
    const secretRow = await this.#db.withUser({ userId }, (tx) => tx.query<{ client_id: string; secret_id: string }>("SELECT client_id, secret_id FROM integration_oauth_clients WHERE user_id = $1 AND provider = 'google'", [userId]));
    const row = secretRow.rows[0];
    if (!row) throw new SignInError(409, 'Add your Google client ID and secret first (Connections > Google sign-in setup).');
    const clientSecret = await this.#db.withUser({ userId }, (tx) => this.#store(tx).get(row.secret_id, { userId }));

    this.#inFlight.get(accountId)?.close();
    const state = randomBytes(24).toString('base64url');
    const pkce = createPkce();
    let finished = false;

    const server = createServer((req, res) => {
      void (async () => {
        const url = req.url ?? '/';
        if (!url.startsWith('/callback')) { res.writeHead(404).end(); return; }
        const parsed = parseOAuthCallback(url, state);
        if (!parsed.ok) {
          res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE('Sign-in did not finish', parsed.reason));
          await this.#fail(userId, accountId);
          done();
          return;
        }
        try {
          const redirectUri = `http://127.0.0.1:${(server.address() as { port: number }).port}/callback`;
          const tokens = await exchangeGoogleCode({ clientId: row.client_id, clientSecret, code: parsed.code, verifier: pkce.verifier, redirectUri, fetch: this.#fetch });
          const missing = missingScopeMessage(account.app, tokens.grantedScopes);
          if (missing) {
            res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE('Permission missing', missing));
            await this.#fail(userId, accountId);
            done();
            return;
          }
          await this.#saveTokens(userId, accountId, tokens.refreshToken, tokens.email);
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE('You are signed in', 'You can close this tab and go back to JARVIS.'));
        } catch (e) {
          res.writeHead(500, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE('Sign-in failed', e instanceof Error ? e.message : 'Something went wrong.'));
          await this.#fail(userId, accountId);
        }
        done();
      })();
    });
    const done = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      server.close();
      this.#inFlight.delete(accountId);
    };
    const timer = setTimeout(done, TIMEOUT_MS);
    timer.unref();

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
    this.#inFlight.set(accountId, server);
    const redirectUri = `http://127.0.0.1:${(server.address() as { port: number }).port}/callback`;
    const authUrl = buildGoogleAuthUrl({ clientId: row.client_id, redirectUri, app: account.app, state, codeChallenge: pkce.challenge });
    this.#open(authUrl);
    return { authUrl };
  }

  async #saveTokens(userId: string, accountId: string, refreshToken: string, email: string | undefined): Promise<void> {
    await this.#db.withUser({ userId }, async (tx) => {
      const store = this.#store(tx);
      const old = await tx.query<{ secret_id: string }>("SELECT secret_id FROM integration_credentials WHERE account_id = $1 AND role = 'refresh_token'", [accountId]);
      const secretId = await store.put({ userId, kind: 'oauth_refresh_token', label: 'Google refresh token' }, refreshToken);
      await tx.query(
        `INSERT INTO integration_credentials (account_id, user_id, role, secret_id) VALUES ($1,$2,'refresh_token',$3)
         ON CONFLICT (account_id, role) DO UPDATE SET secret_id = EXCLUDED.secret_id`,
        [accountId, userId, secretId],
      );
      if (old.rows[0]) await store.delete(old.rows[0].secret_id);
      await tx.query('UPDATE integration_accounts SET status = $3, external_account = COALESCE($4, external_account) WHERE user_id = $1 AND id = $2', [userId, accountId, 'connected', email ?? null]);
    });
  }

  /** Slack: the owner pastes a token from their own Slack app. It is checked, then stored encrypted. */
  async connectSlackToken(userId: string, accountId: string, token: string): Promise<void> {
    const account = (await this.#accounts.list(userId)).find((a) => a.id === accountId);
    if (!account) throw new SignInError(404, 'No such account.');
    if (account.app !== 'slack') throw new SignInError(400, 'Only Slack accounts use a pasted token.');
    let who: { team: string; user: string };
    try {
      who = await verifySlackToken(token, this.#fetch);
    } catch (e) {
      await this.#fail(userId, accountId);
      throw new SignInError(400, e instanceof Error ? e.message : 'Slack did not accept that token.');
    }
    await this.#saveSlack(userId, accountId, token.trim(), `${who.user} @ ${who.team}`);
  }

  async #saveSlack(userId: string, accountId: string, token: string, external: string): Promise<void> {
    return this.#saveAccessToken(userId, accountId, token, 'Slack token', external);
  }

  async #saveAccessToken(userId: string, accountId: string, token: string, label: string, external: string): Promise<void> {
    await this.#db.withUser({ userId }, async (tx) => {
      const store = this.#store(tx);
      const old = await tx.query<{ secret_id: string }>("SELECT secret_id FROM integration_credentials WHERE account_id = $1 AND role = 'access_token'", [accountId]);
      const secretId = await store.put({ userId, kind: 'other', label }, token);
      await tx.query(
        `INSERT INTO integration_credentials (account_id, user_id, role, secret_id) VALUES ($1,$2,'access_token',$3)
         ON CONFLICT (account_id, role) DO UPDATE SET secret_id = EXCLUDED.secret_id`,
        [accountId, userId, secretId],
      );
      if (old.rows[0]) await store.delete(old.rows[0].secret_id);
      await tx.query('UPDATE integration_accounts SET status = $3, external_account = $4 WHERE user_id = $1 AND id = $2', [userId, accountId, 'connected', external]);
    });
  }

  /** The stored Slack token for an account. */
  async slackToken(userId: string, accountId: string): Promise<string> {
    const token = await this.#db.withUser({ userId }, async (tx) => {
      const r = await tx.query<{ secret_id: string }>("SELECT secret_id FROM integration_credentials WHERE account_id = $1 AND role = 'access_token'", [accountId]);
      return r.rows[0] ? this.#store(tx).get(r.rows[0].secret_id, { userId }) : undefined;
    });
    if (!token) throw new SignInError(409, 'This Slack account has no token. Paste one in Connections.');
    return token;
  }

  async #fail(userId: string, accountId: string): Promise<void> {
    await this.#accounts.setStatus(userId, accountId, 'error').catch(() => {});
  }

  readonly #access = new Map<string, { token: string; expiresAt: number }>();

  /** A valid Google access token for the account, refreshed from the stored refresh token and cached until shortly before expiry. */
  async accessToken(userId: string, accountId: string): Promise<string> {
    const hit = this.#access.get(accountId);
    if (hit && hit.expiresAt > Date.now() + 60_000) return hit.token;
    const refresh = await this.refreshToken(userId, accountId);
    if (!refresh) throw new SignInError(409, 'This account is not signed in. Sign in from Connections.');
    const row = (await this.#db.withUser({ userId }, (tx) => tx.query<{ client_id: string; secret_id: string }>("SELECT client_id, secret_id FROM integration_oauth_clients WHERE user_id = $1 AND provider = 'google'", [userId]))).rows[0];
    if (!row) throw new SignInError(409, 'Google sign-in is not set up.');
    const clientSecret = await this.#db.withUser({ userId }, (tx) => this.#store(tx).get(row.secret_id, { userId }));
    try {
      const t = await refreshGoogleToken({ clientId: row.client_id, clientSecret, refreshToken: refresh, fetch: this.#fetch });
      this.#access.set(accountId, { token: t.accessToken, expiresAt: Date.now() + t.expiresInSeconds * 1000 });
      return t.accessToken;
    } catch (e) {
      if (e instanceof Error && /sign in again/i.test(e.message)) await this.#fail(userId, accountId);
      throw e;
    }
  }

  /** The stored refresh token for an account (for the tool host), or undefined when not signed in. */
  async refreshToken(userId: string, accountId: string): Promise<string | undefined> {
    return this.#db.withUser({ userId }, async (tx) => {
      const r = await tx.query<{ secret_id: string }>("SELECT secret_id FROM integration_credentials WHERE account_id = $1 AND role = 'refresh_token'", [accountId]);
      return r.rows[0] ? this.#store(tx).get(r.rows[0].secret_id, { userId }) : undefined;
    });
  }
}
