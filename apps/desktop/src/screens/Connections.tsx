/**
 * Connections (Phase 5, spec Module 07): your accounts for apps like Gmail and
 * Slack. Several per app, each marked work or personal, optionally limited to
 * certain workspaces. Signing in (OAuth) arrives next; until then accounts show
 * "needs sign-in" and JARVIS never uses them.
 */
import { useEffect, useState } from 'react';
import { AppCard } from '../components/AppCard.tsx';
import { GithubCard } from '../components/GithubCard.tsx';
import { Api, type IntegrationAccount, type IntegrationApp, type Workspace } from '../api.ts';
import { SLACK_MANIFEST } from '../slack-manifest.ts';
import { friendlyError } from '../errors.ts';

const errText = (e: unknown): string => friendlyError(e instanceof Error ? e.message : String(e));

export function Connections({ api, workspaceId, workspaceName, onOpenRepositories, onAddRepository }: {
  api: Api; workspaceId?: string | undefined; workspaceName?: string | undefined;
  /** Go to the repositories on Develop. */
  onOpenRepositories?: () => void;
  /** Go to Develop with its one add panel open. */
  onAddRepository?: () => void;
}) {
  const [apps, setApps] = useState<IntegrationApp[]>([]);
  const [accounts, setAccounts] = useState<IntegrationAccount[]>([]);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [adding, setAdding] = useState<string | null>(null);
  const [google, setGoogle] = useState<{ configured: boolean; clientId?: string }>({ configured: false });
  const [setup, setSetup] = useState(false);
  const [slack, setSlack] = useState<{ configured: boolean; clientId?: string }>({ configured: false });
  const [slackSetup, setSlackSetup] = useState(false);
  const [github, setGithub] = useState<{ configured: boolean; clientId?: string }>({ configured: false });
  const [githubSetup, setGithubSetup] = useState(false);
  const [githubCode, setGithubCode] = useState<{ accountId: string; code: string; url: string } | null>(null);
  const [signingIn, setSigningIn] = useState<string | null>(null);
  /** A GitHub sign-in through the browser that is waiting for the owner to finish. */
  const [browserFor, setBrowserFor] = useState<{ id: string; ac: AbortController; startedAt: number } | null>(null);
  /** How many repositories this workspace has, for the quiet link under the GitHub accounts. */
  /** A sign-in that did not finish, said right under the account it was for. */
  const [rowError, setRowError] = useState<{ id: string; text: string } | null>(null);
  const [repos, setRepos] = useState<{ id: string; name: string }[] | null>(null);
  useEffect(() => { api.devRepos(workspaceId).then((r) => setRepos(r.map((x) => ({ id: x.id, name: x.name })))).catch(() => setRepos(null)); }, [api, workspaceId]);
  const [testOut, setTestOut] = useState<{ id: string; text: string } | null>(null);

  /** Connect GitHub through the browser, like a terminal login: this computer's Git Credential Manager opens GitHub's page. */
  async function signInBrowser(a: IntegrationAccount) {
    if (browserFor) return;
    const ac = new AbortController();
    setBrowserFor({ id: a.id, ac, startedAt: Date.now() });
    setError(null);
    setRowError(null);
    try {
      await api.signInGithubBrowser(a.id, ac.signal);
      await refresh();
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError') && !ac.signal.aborted) setRowError({ id: a.id, text: errText(e) });
    } finally {
      setBrowserFor(null);
    }
  }

  async function testSlack(a: IntegrationAccount) {
    setError(null);
    setTestOut({ id: a.id, text: 'Listing Slack channels…' });
    const ws = workspaces.find((w) => (a.workspaceIds ? a.workspaceIds.includes(w.id) : w.type === (a.kind === 'work' ? 'company' : 'personal')));
    if (!ws) { setTestOut({ id: a.id, text: `No ${a.kind === 'work' ? 'company' : 'personal'} workspace to use this account in.` }); return; }
    try {
      const r = await api.executeTool({ toolId: 'slack.list_channels', workspaceId: ws.id, accountId: a.id, args: {} });
      setTestOut({ id: a.id, text: r.kind === 'ok' ? (r.content ?? '') : `${r.kind}: ${r.reason ?? r.message ?? ''}` });
    } catch (e) {
      setTestOut({ id: a.id, text: errText(e) });
    }
  }

  async function testGmail(a: IntegrationAccount) {
    setError(null);
    setTestOut({ id: a.id, text: 'Searching your last 7 days of email…' });
    const ws = workspaces.find((w) => (a.workspaceIds ? a.workspaceIds.includes(w.id) : w.type === (a.kind === 'work' ? 'company' : 'personal')));
    if (!ws) { setTestOut({ id: a.id, text: `No ${a.kind === 'work' ? 'company' : 'personal'} workspace to use this account in.` }); return; }
    try {
      const r = await api.executeTool({ toolId: 'gmail.search', workspaceId: ws.id, accountId: a.id, args: { query: 'newer_than:7d', maxResults: 5 } });
      setTestOut({ id: a.id, text: r.kind === 'ok' ? (r.content ?? '') : `${r.kind}: ${r.reason ?? r.message ?? ''}` });
    } catch (e) {
      setTestOut({ id: a.id, text: errText(e) });
    }
  }

  // While a sign-in is open in the browser, watch for it to finish.
  useEffect(() => {
    if (!signingIn) return;
    const t = setInterval(() => { void refresh(); }, 2000);
    const stop = setTimeout(() => setSigningIn(null), 5 * 60_000);
    return () => { clearInterval(t); clearTimeout(stop); };
  }, [signingIn]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (signingIn && accounts.find((a) => a.id === signingIn)?.status !== 'needs_sign_in') setSigningIn(null);
  }, [accounts, signingIn]);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    try {
      const [a, acc, ws, g, sl, gh] = await Promise.all([api.integrationApps(), api.integrationAccounts(), api.workspaces(), api.googleClient().catch(() => ({ configured: false }) as { configured: boolean; clientId?: string }), api.slackClient().catch(() => ({ configured: false }) as { configured: boolean; clientId?: string }), api.githubClient().catch(() => ({ configured: false }) as { configured: boolean; clientId?: string })]);
      setGoogle(g);
      setSlack(sl);
      setGithub(gh);
      setApps(a);
      setAccounts(acc);
      setWorkspaces(ws);
    } catch (e) {
      setError(errText(e));
    }
  }
  useEffect(() => { void refresh(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function act(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError(errText(e));
    }
  }

  const wsName = (id: string) => workspaces.find((w) => w.id === id)?.name ?? 'a deleted workspace';

  return (
    <div className="connections">
      <h1>Connections</h1>
      <p className="muted">Connect your apps. You can add several accounts for the same app (for example a work Gmail and a personal Gmail). JARVIS keeps work and personal apart, and always asks before sending or posting anything.</p>
      {error && <div className="error" role="alert">{error}</div>}

      {apps.map((app) => {
        const mine = accounts.filter((a) => a.app === app.id);
        if (app.id === 'github') {
          return (
            <GithubCard
              key={app.id}
              accounts={mine}
              workspaceName={workspaceName}
              nameOf={wsName}
              repos={repos}
              waiting={browserFor ? { id: browserFor.id, startedAt: browserFor.startedAt } : null}
              device={githubCode && signingIn === githubCode.accountId ? githubCode : null}
              failed={rowError}
              appKeysConfigured={github.configured}
              onAppKeys={() => setGithubSetup(true)}
              onSignIn={(a) => void signInBrowser(a)}
              onCancelWait={() => browserFor?.ac.abort()}
              onDeviceCode={(a) => void act(async () => {
                if (!github.configured) { setGithubSetup(true); throw new Error('Finish the one-time GitHub setup in the window that just opened, then choose Use a device code instead again.'); }
                browserFor?.ac.abort();
                const r = await api.signInIntegration(a.id);
                if (r.userCode) setGithubCode({ accountId: a.id, code: r.userCode, url: r.authUrl });
                setSigningIn(a.id);
              })}
              onToggle={(a, enabled) => void act(() => api.updateIntegrationAccount(a.id, { enabled }))}
              onRemove={(a) => void act(() => api.deleteIntegrationAccount(a.id))}
              onAddAccount={() => setAdding('github')}
              onOpenDevelop={() => onOpenRepositories?.()}
              onAddRepository={() => onAddRepository?.()}
            />
          );
        }
        const google_ = app.id === 'gmail' || app.id === 'google-calendar';
        return (
          <AppCard
            key={app.id}
            app={app}
            accounts={mine}
            nameOf={wsName}
            kindOf={(a) => shownKind(a, workspaces)}
            signingId={signingIn && mine.some((a) => a.id === signingIn) ? signingIn : null}
            signingHint={google_
              ? `Google is open in your browser. Tick the box for ${app.id === 'gmail' ? 'viewing your email' : 'viewing your calendars'} and continue. No such box? The permission is missing from your Google project: open App keys and follow the Data access step.`
              : "Slack is open in your browser: click Allow. Your browser may warn the connection is not private; that is JARVIS's own temporary address on this computer (localhost). Choose Advanced, then Continue."}
            connectLabel={app.id === 'slack' ? 'Connect Slack' : 'Sign in'}
            onAppKeys={app.id === 'slack' ? (slack.configured ? () => setSlackSetup(true) : null) : google_ && google.configured ? () => setSetup(true) : null}
            onSignIn={(a) => void act(async () => {
              if (google_ && !google.configured) { setSetup(true); throw new Error('Finish the one-time Google setup in the window that just opened, then press Sign in again.'); }
              if (app.id === 'slack' && !slack.configured) { setSlackSetup(true); throw new Error('Finish the one-time Slack setup in the window that just opened, then press Connect Slack again.'); }
              await api.signInIntegration(a.id);
              setSigningIn(a.id);
            })}
            onCancelWait={() => setSigningIn(null)}
            onToggle={(a, enabled) => void act(() => api.updateIntegrationAccount(a.id, { enabled }))}
            onRemove={(a) => void act(() => api.deleteIntegrationAccount(a.id))}
            onAdd={() => setAdding(app.id)}
            onTest={app.id === 'slack' ? (a) => void testSlack(a) : app.id === 'gmail' ? (a) => void testGmail(a) : undefined}
            test={testOut}
            onClearTest={() => setTestOut(null)}
            onSaveToken={app.id === 'slack' ? (a, token) => act(async () => { await api.setSlackToken(a.id, token); }) : undefined}
          />
        );
      })}

      {githubSetup && <GithubSetup current={github.clientId} onClose={() => setGithubSetup(false)} onSave={(id) => act(async () => { await api.setGithubClient(id); setGithubSetup(false); })} />}
      {slackSetup && <SlackSetup current={slack.clientId} onClose={() => setSlackSetup(false)} onSave={(id, secret) => act(async () => { await api.setSlackClient(id, secret); setSlackSetup(false); })} />}
      {setup && <GoogleSetup current={google.clientId} onClose={() => setSetup(false)} onSave={(id, secret) => act(async () => { await api.setGoogleClient(id, secret); setSetup(false); })} />}

      {adding && (
        <AddAccount
          app={apps.find((a) => a.id === adding)!}
          workspaces={workspaces}
          onClose={() => setAdding(null)}
          onAdd={(input) => act(async () => { await api.addIntegrationAccount(input); setAdding(null); })}
        />
      )}
    </div>
  );
}

export function AddAccount({ app, workspaces, onClose, onAdd }: {
  app: IntegrationApp;
  workspaces: Workspace[];
  onClose: () => void;
  onAdd: (input: { app: string; label: string; kind: 'work' | 'personal'; workspaceIds?: string[] }) => Promise<void>;
}) {
  const [label, setLabel] = useState('');
  const [kind, setKind] = useState<'work' | 'personal'>('personal');
  const [limit, setLimit] = useState<string[]>([]);
  const [kindTouched, setKindTouched] = useState(false);
  const chooseLimit = (next: string[]) => {
    setLimit(next);
    // Limiting to company workspaces means a work account (unless the owner already chose).
    if (!kindTouched && next.length > 0) setKind(next.every((id) => workspaces.find((w) => w.id === id)?.type === 'company') ? 'work' : 'personal');
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>Add {app.name} account</h2>
        <label>Name</label>
        <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={kind === 'work' ? `Work ${app.name}` : `Personal ${app.name}`} autoFocus />
        <label>Is this a work or personal account?</label>
        <select value={kind} onChange={(e) => { setKindTouched(true); setKind(e.target.value as 'work' | 'personal'); }}>
          <option value="personal">Personal</option>
          <option value="work">Work</option>
        </select>
        <p className="muted small">Work accounts are used in company workspaces and personal ones everywhere else, unless you limit it below.</p>
        <label>Limit to these workspaces (optional)</label>
        {workspaces.map((w) => (
          <label key={w.id} className="small">
            <input type="checkbox" checked={limit.includes(w.id)} onChange={(e) => chooseLimit(e.target.checked ? [...limit, w.id] : limit.filter((x) => x !== w.id))} /> {w.name}
          </label>
        ))}
        <div className="row-end">
          <button className="ghost" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={!label.trim()} onClick={() => void onAdd({ app: app.id, label, kind, ...(limit.length ? { workspaceIds: limit } : {}) })}>Add</button>
        </div>
      </div>
    </div>
  );
}

const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.readonly';

export function GithubSetup({ current, onClose, onSave }: { current: string | undefined; onClose: () => void; onSave: (clientId: string) => Promise<void> }) {
  const [id, setId] = useState(current ?? '');
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>GitHub setup (once)</h2>
        <ol className="small muted">
          <li>On github.com open Settings, Developer settings, OAuth Apps, New OAuth App. Any name; the homepage and callback URL can both be <code>http://localhost</code>.</li>
          <li>On the app's page, tick <b>Enable Device Flow</b> and save.</li>
          <li>Copy the <b>Client ID</b> into the box below. There is no secret to copy. If your repositories belong to a company organisation, an owner may need to approve the app for that organisation.</li>
        </ol>
        <label>Client ID</label>
        <input value={id} onChange={(e) => setId(e.target.value)} placeholder="Ov23… or Iv1…" autoComplete="off" />
        <div className="row-end">
          <button className="ghost" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={!id.trim()} onClick={() => void onSave(id.trim())}>Save</button>
        </div>
      </div>
    </div>
  );
}

export function SlackSetup({ current, onClose, onSave }: { current: string | undefined; onClose: () => void; onSave: (clientId: string, clientSecret: string) => Promise<void> }) {
  const [id, setId] = useState(current ?? '');
  const [secret, setSecret] = useState('');
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>Slack setup (once)</h2>
        <ol className="small muted">
          <li><button type="button" className="ghost small" onClick={() => void navigator.clipboard.writeText(SLACK_MANIFEST).catch(() => {})}>Copy the app manifest</button>. At api.slack.com/apps choose Create New App, From a manifest, pick your workspace and paste it.</li>
          <li>On the app's Basic Information page, copy the Client ID and Client Secret into the boxes below. A work workspace may need an admin to approve the app; it only reads as you.</li>
        </ol>
        <label>Client ID</label>
        <input value={id} onChange={(e) => setId(e.target.value)} placeholder="1234567890.0987654321" autoComplete="off" />
        <label>Client secret</label>
        <input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" />
        <div className="row-end">
          <button className="ghost" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={!id.trim() || !secret.trim()} onClick={() => void onSave(id.trim(), secret.trim())}>Save</button>
        </div>
      </div>
    </div>
  );
}

export function GoogleSetup({ current, onClose, onSave }: { current: string | undefined; onClose: () => void; onSave: (clientId: string, clientSecret: string) => Promise<void> }) {
  const [id, setId] = useState(current ?? '');
  const [secret, setSecret] = useState('');
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>Google sign-in setup</h2>
        <ol className="small muted">
          <li>Open console.cloud.google.com and create a project (any name).</li>
          <li>APIs &amp; Services &rarr; Library: enable the <b>Gmail API</b> and <b>Google Calendar API</b>.</li>
          <li>Google Auth Platform (OAuth consent screen): choose External, add yourself as a test user.</li>
          <li><b>Data access (Scopes) &rarr; Add or remove scopes</b>: add these two permissions, then Save. Without this step Google signs you in but shows no Gmail or Calendar checkbox, and JARVIS gets no access.
            <div><code>{GMAIL_SCOPE}</code><button type="button" className="ghost small" onClick={() => void navigator.clipboard.writeText(GMAIL_SCOPE).catch(() => {})}>Copy</button></div>
            <div><code>{CALENDAR_SCOPE}</code><button type="button" className="ghost small" onClick={() => void navigator.clipboard.writeText(CALENDAR_SCOPE).catch(() => {})}>Copy</button></div>
            <div>If you cannot find them in the list, paste them into &ldquo;Manually add scopes&rdquo;. Both are marked sensitive; that is expected for your own test account.</div>
          </li>
          <li>Optional: on the Audience page choose Publish app, or Google signs you out every 7 days while the app is in Testing.</li>
          <li>Credentials &rarr; Create credentials &rarr; OAuth client ID &rarr; type <b>Desktop app</b>.</li>
          <li>Paste the client ID and secret here. They are stored encrypted on this computer.</li>
        </ol>
        <label>Client ID</label>
        <input value={id} onChange={(e) => setId(e.target.value)} placeholder="1234-abc.apps.googleusercontent.com" autoComplete="off" />
        <label>Client secret</label>
        <input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" />
        <div className="row-end">
          <button className="ghost" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={!id.trim() || !secret.trim()} onClick={() => void onSave(id, secret)}>Save</button>
        </div>
      </div>
    </div>
  );
}

/** The badge follows where the account is allowed: an account limited to company workspaces reads as work, whatever was picked when it was added. */
function shownKind(a: { kind: 'work' | 'personal'; workspaceIds?: string[] | undefined }, workspaces: Workspace[]): 'work' | 'personal' {
  if (!a.workspaceIds || a.workspaceIds.length === 0) return a.kind;
  const types = a.workspaceIds.map((id) => workspaces.find((w) => w.id === id)?.type);
  if (types.every((x) => x === 'company')) return 'work';
  if (types.every((x) => x === 'personal')) return 'personal';
  return a.kind;
}
