/**
 * GitHub for the development workforce: sign in with GitHub's device flow (the owner types a short code on github.com; no redirect
 * and no token to paste), list the owner's repositories, and open pull requests through the API. `fetch` is injected so it is
 * testable without GitHub. Tokens are never put in error messages.
 */
const WEB = 'https://github.com';
const API = 'https://api.github.com';
const UA = 'JARVIS-personal-assistant';

/** What JARVIS asks for: read and write repositories (to push a branch and open a pull request). */
export const GITHUB_SCOPE = 'repo';

export interface DeviceCode {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  /** Seconds to wait between checks. */
  interval: number;
  expiresIn: number;
}

const form = (o: Record<string, string>): string => new URLSearchParams(o).toString();

export async function startDeviceFlow(clientId: string, f: typeof fetch = fetch): Promise<DeviceCode> {
  const res = await f(`${WEB}/login/device/code`, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', 'user-agent': UA }, body: form({ client_id: clientId, scope: GITHUB_SCOPE }) });
  const b = (await res.json().catch(() => ({}))) as { device_code?: string; user_code?: string; verification_uri?: string; interval?: number; expires_in?: number; error?: string; error_description?: string };
  if (!b.device_code || !b.user_code) {
    const hint = b.error === 'device_flow_disabled' ? 'Device flow is off for this GitHub app. Open the app on GitHub (Settings, Developer settings, OAuth Apps) and tick "Enable Device Flow".' : b.error === 'incorrect_client_credentials' ? 'GitHub does not recognise that Client ID.' : `GitHub refused to start the sign-in (${b.error ?? res.status}).`;
    throw new Error(hint);
  }
  return { deviceCode: b.device_code, userCode: b.user_code, verificationUri: b.verification_uri ?? `${WEB}/login/device`, interval: Math.max(b.interval ?? 5, 1), expiresIn: b.expires_in ?? 900 };
}

export type DevicePoll = { kind: 'pending' } | { kind: 'slow_down' } | { kind: 'denied' } | { kind: 'expired' } | { kind: 'token'; token: string; scopes: string[] };

export async function pollDeviceFlow(clientId: string, deviceCode: string, f: typeof fetch = fetch): Promise<DevicePoll> {
  const res = await f(`${WEB}/login/oauth/access_token`, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', 'user-agent': UA }, body: form({ client_id: clientId, device_code: deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }) });
  const b = (await res.json().catch(() => ({}))) as { access_token?: string; scope?: string; error?: string };
  if (b.access_token) return { kind: 'token', token: b.access_token, scopes: (b.scope ?? '').split(',').filter(Boolean) };
  switch (b.error) {
    case 'authorization_pending': return { kind: 'pending' };
    case 'slow_down': return { kind: 'slow_down' };
    case 'access_denied': return { kind: 'denied' };
    case 'expired_token': return { kind: 'expired' };
    default: throw new Error(`GitHub refused the sign-in (${b.error ?? res.status}).`);
  }
}

async function api(token: string, path: string, f: typeof fetch, init?: RequestInit): Promise<{ status: number; body: unknown }> {
  const res = await f(`${API}${path}`, { ...init, headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'x-github-api-version': '2022-11-28', 'user-agent': UA, ...(init?.body ? { 'content-type': 'application/json' } : {}) } });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

export async function verifyGithubToken(token: string, f: typeof fetch = fetch): Promise<{ login: string }> {
  const r = await api(token, '/user', f);
  const login = (r.body as { login?: string }).login;
  if (r.status !== 200 || !login) throw new Error(r.status === 401 ? 'GitHub rejected the sign-in. Connect again.' : `GitHub did not answer as expected (${r.status}).`);
  return { login };
}

export interface GithubRepo {
  fullName: string;
  private: boolean;
  defaultBranch: string;
  cloneUrl: string;
  description: string;
  pushedAt: string;
}

/** The repositories the signed-in person can push to, most recently pushed first (up to 300). */
export async function listGithubRepos(token: string, f: typeof fetch = fetch): Promise<GithubRepo[]> {
  const out: GithubRepo[] = [];
  for (let page = 1; page <= 3; page++) {
    const r = await api(token, `/user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member&page=${page}`, f);
    if (r.status !== 200 || !Array.isArray(r.body)) throw new Error(r.status === 401 ? 'GitHub rejected the sign-in. Connect again.' : `GitHub did not list the repositories (${r.status}).`);
    for (const x of r.body as { full_name: string; private: boolean; default_branch: string; clone_url: string; description: string | null; pushed_at: string | null; permissions?: { push?: boolean } }[]) {
      if (x.permissions && x.permissions.push === false) continue;
      out.push({ fullName: x.full_name, private: x.private, defaultBranch: x.default_branch, cloneUrl: x.clone_url, description: x.description ?? '', pushedAt: x.pushed_at ?? '' });
    }
    if ((r.body as unknown[]).length < 100) break;
  }
  return out;
}

/** owner/repo from any GitHub remote url (https, ssh, with or without .git); undefined for anything else. */
export function parseGithubRemote(url: string): { owner: string; repo: string } | undefined {
  const m = /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url.trim());
  return m ? { owner: m[1]!, repo: m[2]! } : undefined;
}

/** The headers git needs to talk to github.com as the owner, passed through the environment so the token is not in a command line. */
export function gitAuthEnv(token: string): Record<string, string> {
  const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
  return { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader', GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`, GIT_TERMINAL_PROMPT: '0' };
}

export async function createPullRequest(token: string, i: { owner: string; repo: string; head: string; base: string; title: string; body: string }, f: typeof fetch = fetch): Promise<{ url: string; number: number }> {
  const r = await api(token, `/repos/${encodeURIComponent(i.owner)}/${encodeURIComponent(i.repo)}/pulls`, f, { method: 'POST', body: JSON.stringify({ title: i.title, head: i.head, base: i.base, body: i.body }) });
  const b = r.body as { html_url?: string; number?: number; message?: string; errors?: { message?: string }[] };
  if (r.status === 201 && b.html_url) return { url: b.html_url, number: b.number ?? 0 };
  const why = [b.message, ...(b.errors ?? []).map((e) => e.message)].filter(Boolean).join('; ').slice(0, 300);
  if (r.status === 422 && /already exists/i.test(why)) throw new Error('A pull request for this branch already exists on GitHub.');
  if (r.status === 401 || r.status === 403 || r.status === 404) throw new Error(`GitHub would not let JARVIS open the pull request (${r.status}${why ? `: ${why}` : ''}). Check that the signed-in account can push to ${i.owner}/${i.repo}.`);
  throw new Error(`GitHub refused the pull request (${r.status}${why ? `: ${why}` : ''}).`);
}
