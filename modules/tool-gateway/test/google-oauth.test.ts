import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { GOOGLE_SCOPES, REQUIRED_SCOPE, buildGoogleAuthUrl, createPkce, exchangeGoogleCode, missingScopeMessage, parseOAuthCallback, refreshGoogleToken } from '../src/index.ts';

test('PKCE: the challenge is the base64url SHA-256 of the verifier, and each pair is fresh', async () => {
  const a = createPkce();
  const b = createPkce();
  assert.notEqual(a.verifier, b.verifier);
  assert.match(a.verifier, /^[A-Za-z0-9_-]{43,128}$/);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(a.verifier)));
  assert.equal(a.challenge, Buffer.from(digest).toString('base64url'));
});

test('the sign-in URL asks for offline access, only the scopes of the chosen app, and carries state and PKCE', () => {
  const url = new URL(buildGoogleAuthUrl({ clientId: 'cid.apps.googleusercontent.com', redirectUri: 'http://127.0.0.1:5555/callback', app: 'gmail', state: 'st4te', codeChallenge: 'chal' }));
  assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  const p = url.searchParams;
  assert.equal(p.get('response_type'), 'code');
  assert.equal(p.get('client_id'), 'cid.apps.googleusercontent.com');
  assert.equal(p.get('redirect_uri'), 'http://127.0.0.1:5555/callback');
  assert.equal(p.get('access_type'), 'offline');
  assert.equal(p.get('prompt'), 'consent');
  assert.equal(p.get('state'), 'st4te');
  assert.equal(p.get('code_challenge'), 'chal');
  assert.equal(p.get('code_challenge_method'), 'S256');
  const scopes = (p.get('scope') ?? '').split(' ');
  assert.ok(scopes.includes('https://www.googleapis.com/auth/gmail.readonly'));
  assert.ok(scopes.includes('openid') && scopes.includes('email'), 'so we can show which Google account signed in');
  assert.equal(scopes.some((s) => s.includes('calendar')), false);
  assert.equal(scopes.some((s) => /gmail\.(send|modify|compose)|mail\.google\.com/.test(s)), false, 'read-only first');
});

test('calendar asks for calendar read-only', () => {
  assert.ok(GOOGLE_SCOPES['google-calendar']!.includes('https://www.googleapis.com/auth/calendar.readonly'));
});

test('the callback must carry the state we sent and a code', () => {
  assert.deepEqual(parseOAuthCallback('/callback?code=abc&state=s1', 's1'), { ok: true, code: 'abc' });
  assert.deepEqual(parseOAuthCallback('/callback?code=abc&state=other', 's1'), { ok: false, reason: 'State mismatch: this sign-in was not started by JARVIS.' });
  assert.deepEqual(parseOAuthCallback('/callback?error=access_denied&state=s1', 's1'), { ok: false, reason: 'Sign-in was cancelled or refused (access_denied).' });
  assert.equal(parseOAuthCallback('/callback?state=s1', 's1').ok, false);
});

function fakeFetch(handler: (url: string, body: URLSearchParams) => { status?: number; json: unknown }): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const r = handler(String(url), new URLSearchParams(String(init?.body ?? '')));
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

test('exchanging the code returns the refresh token and the signed-in email', async () => {
  const idToken = `x.${Buffer.from(JSON.stringify({ email: 'me@example.com' })).toString('base64url')}.y`;
  let seen: URLSearchParams | undefined;
  const t = await exchangeGoogleCode({
    clientId: 'cid', clientSecret: 'sec', code: 'the-code', verifier: 'ver', redirectUri: 'http://127.0.0.1:1/callback',
    fetch: fakeFetch((url, body) => { seen = body; assert.equal(url, 'https://oauth2.googleapis.com/token'); return { json: { access_token: 'at', refresh_token: 'rt', expires_in: 3600, id_token: idToken, scope: 'openid https://www.googleapis.com/auth/gmail.readonly' } }; }),
  });
  assert.equal(t.refreshToken, 'rt');
  assert.equal(t.accessToken, 'at');
  assert.equal(t.email, 'me@example.com');
  assert.equal(missingScopeMessage('gmail', t.grantedScopes), undefined);
  assert.match(missingScopeMessage('gmail', ['openid'])!, /did not grant permission/);
  assert.equal(seen!.get('grant_type'), 'authorization_code');
  assert.equal(seen!.get('code_verifier'), 'ver');
  assert.equal(seen!.get('client_secret'), 'sec');
});

test('no refresh token means we cannot stay signed in: say so', async () => {
  await assert.rejects(
    exchangeGoogleCode({ clientId: 'c', clientSecret: 's', code: 'x', verifier: 'v', redirectUri: 'r', fetch: fakeFetch(() => ({ json: { access_token: 'at', expires_in: 3600 } })) }),
    /refresh token/i,
  );
});

test('Google errors become readable messages, never leaking the secret', async () => {
  await assert.rejects(
    exchangeGoogleCode({ clientId: 'c', clientSecret: 'TOP-SECRET', code: 'x', verifier: 'v', redirectUri: 'r', fetch: fakeFetch(() => ({ status: 400, json: { error: 'invalid_grant', error_description: 'Bad Request' } })) }),
    (e: Error) => /invalid_grant/.test(e.message) && !e.message.includes('TOP-SECRET'),
  );
});

test('refreshing returns a new access token, and a revoked grant is a clear error', async () => {
  const ok = await refreshGoogleToken({ clientId: 'c', clientSecret: 's', refreshToken: 'rt', fetch: fakeFetch((_u, b) => { assert.equal(b.get('grant_type'), 'refresh_token'); return { json: { access_token: 'new', expires_in: 3599 } }; }) });
  assert.equal(ok.accessToken, 'new');
  assert.equal(ok.expiresInSeconds, 3599);
  await assert.rejects(
    refreshGoogleToken({ clientId: 'c', clientSecret: 's', refreshToken: 'rt', fetch: fakeFetch(() => ({ status: 400, json: { error: 'invalid_grant' } })) }),
    /sign in again/i,
  );
});

test('the consent URL for each app asks for that app\'s permission, and the permission it needs is always among those asked for', () => {
  for (const [app, scope] of [['gmail', 'https://www.googleapis.com/auth/gmail.readonly'], ['google-calendar', 'https://www.googleapis.com/auth/calendar.readonly']] as const) {
    const u = new URL(buildGoogleAuthUrl({ clientId: 'cid.apps.googleusercontent.com', redirectUri: 'http://127.0.0.1:1/callback', app, state: 's', codeChallenge: 'c' }));
    const asked = u.searchParams.get('scope')!.split(' ');
    assert.ok(asked.includes(scope), `${app} asks for ${scope}`);
    assert.ok(asked.includes(REQUIRED_SCOPE[app]!));
    assert.equal(u.searchParams.get('prompt'), 'consent');
    assert.equal(u.searchParams.get('access_type'), 'offline');
  }
});

test('when Google signs in but grants no Gmail or Calendar permission, the message says what was granted and how to fix the consent screen', () => {
  const g = missingScopeMessage('gmail', ['openid', 'https://www.googleapis.com/auth/userinfo.email'])!;
  assert.match(g, /did not grant permission to read Gmail/);
  assert.match(g, /granted: userinfo\.email/);
  assert.match(g, /Data access/);
  assert.match(g, /gmail\.readonly/);
  assert.match(g, /View your email messages and settings/);
  const c = missingScopeMessage('google-calendar', ['openid'])!;
  assert.match(c, /Calendar/);
  assert.match(c, /granted: only your name and email/);
  assert.match(c, /calendar\.readonly/);
  assert.equal(missingScopeMessage('gmail', ['https://www.googleapis.com/auth/gmail.readonly']), undefined);
});

test('the setup screen tells the owner to add the very scopes the code asks for', () => {
  const screen = readFileSync(new URL('../../../apps/desktop/src/screens/Connections.tsx', import.meta.url), 'utf8');
  for (const scope of Object.values(REQUIRED_SCOPE)) assert.ok(screen.includes(scope), `the setup screen shows ${scope}`);
  assert.match(screen, /Data access/);
});
