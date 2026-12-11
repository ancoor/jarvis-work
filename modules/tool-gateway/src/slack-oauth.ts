/**
 * Slack sign-in with OAuth (the "Connect Slack" button). The owner creates the Slack app once (from the manifest);
 * JARVIS keeps its client id and secret, sends the owner to Slack to click Allow, and receives a user token for
 * their own account. Pure helpers here; the local listener lives in the API.
 */
export const SLACK_REDIRECT_PORT = 53682;
export const SLACK_REDIRECT_URI = `https://localhost:${SLACK_REDIRECT_PORT}/slack`;

/** What the app is asked for: read your channels, DMs and group DMs, resolve names, and post (only after you approve). */
export const SLACK_USER_SCOPES = [
  'channels:history', 'channels:read', 'groups:history', 'groups:read', 'im:history', 'im:read', 'mpim:history', 'mpim:read', 'users:read', 'chat:write',
] as const;

export function buildSlackAuthUrl(i: { clientId: string; state: string }): string {
  const u = new URL('https://slack.com/oauth/v2/authorize');
  u.searchParams.set('client_id', i.clientId);
  u.searchParams.set('user_scope', SLACK_USER_SCOPES.join(','));
  u.searchParams.set('redirect_uri', SLACK_REDIRECT_URI);
  u.searchParams.set('state', i.state);
  return u.toString();
}

const HINTS: Record<string, string> = {
  invalid_code: 'Slack did not accept that sign-in (it may have expired). Press Connect Slack again.',
  bad_client_secret: 'The Slack app\'s client secret is wrong. Check it in the app\'s Basic Information page.',
  invalid_client_id: 'The Slack app\'s client ID is wrong. Check it in the app\'s Basic Information page.',
  bad_redirect_uri: `Slack does not know the redirect address. In the Slack app open OAuth & Permissions and add ${SLACK_REDIRECT_URI} under Redirect URLs (the manifest does this).`,
  redirect_uri_mismatch: `Slack does not know the redirect address. In the Slack app open OAuth & Permissions and add ${SLACK_REDIRECT_URI} under Redirect URLs (the manifest does this).`,
};

export async function exchangeSlackCode(i: { clientId: string; clientSecret: string; code: string; fetch?: typeof fetch }): Promise<{ token: string; team: string; user: string; scopes: string[] }> {
  const f = i.fetch ?? fetch;
  const res = await f('https://slack.com/api/oauth.v2.access', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: i.clientId, client_secret: i.clientSecret, code: i.code, redirect_uri: SLACK_REDIRECT_URI }).toString(),
  });
  const b = (await res.json().catch(() => ({ ok: false, error: 'bad_response' }))) as { ok: boolean; error?: string; team?: { name?: string }; authed_user?: { id?: string; access_token?: string; scope?: string } };
  if (!b.ok) throw new Error(HINTS[b.error ?? ''] ?? `Slack refused the sign-in (${b.error ?? res.status}).`);
  const token = b.authed_user?.access_token;
  if (!token || !token.startsWith('xoxp-')) throw new Error('Slack did not return a user token. The app must ask for user scopes (use the JARVIS manifest).');
  return { token, team: b.team?.name ?? '', user: b.authed_user?.id ?? '', scopes: (b.authed_user?.scope ?? '').split(',').filter(Boolean) };
}

/** Scopes JARVIS needs that Slack did not grant (the owner may have edited the consent). Empty means fine. */
export function missingSlackScopes(granted: readonly string[]): string[] {
  const need = SLACK_USER_SCOPES.filter((s) => s !== 'chat:write'); // posting is optional
  return need.filter((s) => !granted.includes(s));
}
