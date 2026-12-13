/**
 * Google OAuth for an installed (desktop) app: authorization code + PKCE with a
 * loopback redirect (RFC 8252). Pure helpers; `fetch` is injected. JARVIS asks for
 * the smallest read-only scopes first, plus `openid email` only to show which
 * Google account signed in. Tokens are never logged or put in error messages.
 */
import { createHash, randomBytes } from 'node:crypto';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

export const GOOGLE_SCOPES: Record<string, string[]> = {
  gmail: ['openid', 'email', 'https://www.googleapis.com/auth/gmail.readonly'],
  'google-calendar': ['openid', 'email', 'https://www.googleapis.com/auth/calendar.readonly'],
};

export function createPkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

export function buildGoogleAuthUrl(i: { clientId: string; redirectUri: string; app: string; state: string; codeChallenge: string }): string {
  const scopes = GOOGLE_SCOPES[i.app];
  if (!scopes) throw new Error(`No Google scopes defined for ${i.app}.`);
  const u = new URL(AUTH_URL);
  u.search = new URLSearchParams({
    response_type: 'code',
    client_id: i.clientId,
    redirect_uri: i.redirectUri,
    scope: scopes.join(' '),
    state: i.state,
    code_challenge: i.codeChallenge,
    code_challenge_method: 'S256',
    access_type: 'offline',
    prompt: 'consent',
  }).toString();
  return u.toString();
}

export type CallbackResult = { ok: true; code: string } | { ok: false; reason: string };

export function parseOAuthCallback(pathAndQuery: string, expectedState: string): CallbackResult {
  const q = new URL(pathAndQuery, 'http://127.0.0.1').searchParams;
  if (q.get('state') !== expectedState) return { ok: false, reason: 'State mismatch: this sign-in was not started by JARVIS.' };
  const error = q.get('error');
  if (error) return { ok: false, reason: `Sign-in was cancelled or refused (${error}).` };
  const code = q.get('code');
  if (!code) return { ok: false, reason: 'Google did not send a sign-in code.' };
  return { ok: true, code };
}

export interface GoogleTokens {
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
  /** The Google account that signed in, from the id token. */
  email?: string;
  /** The scopes Google actually granted (the owner can untick some on the consent screen). */
  grantedScopes: string[];
}

/** The scope that makes an app's tools work; sign-in must not succeed without it. */
export const REQUIRED_SCOPE: Record<string, string> = {
  gmail: 'https://www.googleapis.com/auth/gmail.readonly',
  'google-calendar': 'https://www.googleapis.com/auth/calendar.readonly',
};

/** What Google calls each permission on its consent screen (so the owner knows which box to look for). */
const CONSENT_LABEL: Record<string, string> = {
  gmail: 'View your email messages and settings',
  'google-calendar': 'See and download any calendar you can access using your Google Calendar',
};

/**
 * Google signs someone in even when it grants none of the Gmail or Calendar permission. The usual reason is that the permission was
 * never added to the Google project's consent screen (Data access), so Google does not offer it. Say exactly that, with what was granted.
 */
export function missingScopeMessage(app: string, granted: readonly string[]): string | undefined {
  const need = REQUIRED_SCOPE[app];
  if (!need || granted.includes(need)) return undefined;
  const name = app === 'gmail' ? 'Gmail' : 'Calendar';
  const got = granted.map((g) => g.replace('https://www.googleapis.com/auth/', '')).filter((g) => g !== 'openid').join(', ') || 'only your name and email';
  return `Google signed you in but did not grant permission to read ${name} (it granted: ${got}). Most often the permission is not added to your Google project's consent screen: in Google Cloud Console open Google Auth Platform, then Data access, choose Add or remove scopes, add ${need}, and Save. If the consent screen did show a box "${CONSENT_LABEL[app]}", it was not ticked. Fix that, then sign in again.`;
}
async function tokenCall(form: Record<string, string>, f: typeof fetch): Promise<Record<string, unknown>> {
  const res = await f(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString() });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const code = typeof body['error'] === 'string' ? body['error'] : `http_${res.status}`;
    throw new Error(`Google refused the request (${code}).`);
  }
  return body;
}

function emailFromIdToken(idToken: unknown): string | undefined {
  if (typeof idToken !== 'string') return undefined;
  try {
    const payload = JSON.parse(Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString('utf8')) as { email?: string };
    return payload.email;
  } catch {
    return undefined;
  }
}

export async function exchangeGoogleCode(i: { clientId: string; clientSecret: string; code: string; verifier: string; redirectUri: string; fetch?: typeof fetch }): Promise<GoogleTokens> {
  const b = await tokenCall({
    grant_type: 'authorization_code', code: i.code, client_id: i.clientId, client_secret: i.clientSecret, redirect_uri: i.redirectUri, code_verifier: i.verifier,
  }, i.fetch ?? fetch);
  if (typeof b['refresh_token'] !== 'string') throw new Error('Google did not return a refresh token, so JARVIS could not stay signed in. Remove JARVIS under your Google account permissions and try again.');
  const email = emailFromIdToken(b['id_token']);
  return {
    accessToken: String(b['access_token']),
    refreshToken: b['refresh_token'],
    expiresInSeconds: Number(b['expires_in'] ?? 3600),
    grantedScopes: typeof b['scope'] === 'string' ? b['scope'].split(' ') : [],
    ...(email ? { email } : {}),
  };
}

export async function refreshGoogleToken(i: { clientId: string; clientSecret: string; refreshToken: string; fetch?: typeof fetch }): Promise<{ accessToken: string; expiresInSeconds: number }> {
  try {
    const b = await tokenCall({ grant_type: 'refresh_token', refresh_token: i.refreshToken, client_id: i.clientId, client_secret: i.clientSecret }, i.fetch ?? fetch);
    return { accessToken: String(b['access_token']), expiresInSeconds: Number(b['expires_in'] ?? 3600) };
  } catch (e) {
    if (e instanceof Error && /invalid_grant/.test(e.message)) throw new Error('Google no longer accepts this sign-in (it was revoked or expired). Please sign in again.');
    throw e;
  }
}
