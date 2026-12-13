/**
 * The GitHub connection card (Connections). One header with one status, one identity card per account with at most one filled button
 * (only when it unblocks the owner), rare actions in a menu, and a tile that says which repositories this workspace has. Repositories are
 * only ever ADDED on Develop: the tile's button is a door to it, never a form of its own.
 */
import { useEffect, useState } from 'react';
import type { IntegrationAccount } from '../api.ts';
import { STATE_TEXT, countdown, initials, repoChips, rollup, rowState, scopeText, type RowState, type Tone } from '../connection-state.ts';
import { AccountRow, ConnectionCard, StatusChip, Switch } from './Connection.tsx';
import { Icon } from './Icon.tsx';
import { RowMenu, type MenuItem } from './RowMenu.tsx';

/** Seconds the browser sign-in is given on the server (it gives up after this). */
const WAIT_MS = 180_000;

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

const STATE_ICON: Record<RowState, 'check' | 'alert' | 'clock' | 'slash'> = { 'signed-in': 'check', paused: 'slash', 'needs-sign-in': 'alert', 'needs-attention': 'alert', waiting: 'clock', failed: 'alert' };
const STATE_TONE: Record<RowState, Tone> = { 'signed-in': 'success', paused: 'neutral', 'needs-sign-in': 'warning', 'needs-attention': 'warning', waiting: 'info', failed: 'danger' };

export interface GithubCardProps {
  accounts: readonly IntegrationAccount[];
  workspaceName?: string | undefined;
  nameOf: (workspaceId: string) => string;
  /** The repositories of the active workspace; null while loading. */
  repos: readonly { id: string; name: string }[] | null;
  /** A browser sign-in that is waiting for the owner. */
  waiting: { id: string; startedAt: number } | null;
  /** A device-code sign-in in progress (the code to type). */
  device: { accountId: string; code: string; url: string } | null;
  /** A sign-in that did not finish, said on its own row. */
  failed: { id: string; text: string } | null;
  /** The older device-code way needs the owner's own GitHub app keys; when set, the header menu can change them. */
  appKeysConfigured: boolean;
  onAppKeys: () => void;
  onSignIn: (a: IntegrationAccount) => void;
  onCancelWait: () => void;
  onDeviceCode: (a: IntegrationAccount) => void;
  onToggle: (a: IntegrationAccount, enabled: boolean) => void;
  onRemove: (a: IntegrationAccount) => void;
  onAddAccount: () => void;
  onOpenDevelop: () => void;
  onAddRepository: () => void;
}

export function GithubCard(p: GithubCardProps) {
  const [confirming, setConfirming] = useState<string | null>(null);
  const now = useNow(p.waiting !== null);
  const ws = p.workspaceName ?? 'this workspace';

  // A failed attempt counts as "needs sign-in" in the header, so it never reads "Connected" while a row is red.
  const chip = rollup(p.accounts.map((a) => ({ status: p.failed?.id === a.id ? 'needs_sign_in' : a.status, enabled: a.enabled })), p.waiting !== null);

  return (
    <ConnectionCard
      label="GitHub"
      mark={<Icon name="develop" size={20} />}
      title="GitHub"
      value="Lets JARVIS work in your repositories. It pushes a branch and opens a pull request only after you approve."
      chip={<StatusChip tone={chip.tone} icon={chip.icon} live>{chip.label}</StatusChip>}
      menu={p.appKeysConfigured ? <RowMenu label="More about GitHub" items={[{ id: 'keys', label: 'Device-code app keys', onSelect: p.onAppKeys }]} /> : undefined}
    >
      {p.accounts.length === 0 ? (
        <div className="cx-empty">
          <p>Connect a GitHub account so JARVIS can work in your repositories. It never pushes without your approval.</p>
          <button type="button" className="primary" onClick={p.onAddAccount}>Connect GitHub</button>
        </div>
      ) : (
        <>
          <div className="cx-label">Accounts</div>
          <ul className="cx-accts">
            {p.accounts.map((a) => {
              const isWaiting = p.waiting?.id === a.id;
              const isDevice = p.device?.accountId === a.id;
              const fail = p.failed?.id === a.id && !isWaiting ? p.failed : null;
              const st = rowState(a, { waiting: isWaiting || isDevice, failed: fail !== null });
              const signedIn = a.status === 'connected';
              const name = a.externalAccount ? `@${a.externalAccount}` : a.label;
              const ring = a.kind === 'work' ? 'work' : a.kind === 'personal' ? 'personal' : 'other';
              const scope = scopeText(a, p.nameOf);
              const stuck = st === 'needs-sign-in' || st === 'needs-attention' || st === 'failed';
              const items: MenuItem[] = [
                ...(signedIn && !isWaiting ? [{ id: 'again', label: 'Sign in again', onSelect: () => p.onSignIn(a) }, { id: 'device', label: 'Use a device code instead', onSelect: () => p.onDeviceCode(a) }] : []),
                { id: 'remove', label: 'Remove account', danger: true, divider: signedIn && !isWaiting, onSelect: () => setConfirming(a.id) },
              ];
              const panel = confirming === a.id ? (
                <div className="cx-panel cx-confirm" role="alertdialog" aria-label={`Remove ${a.label}`} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setConfirming(null); } }}>
                  <span>Remove {a.label}? JARVIS will stop using it. Your repositories stay. You can add it again.</span>
                  <span className="cx-panel-actions">
                    <button type="button" className="ghost small" autoFocus onClick={() => setConfirming(null)}>Cancel</button>
                    <button type="button" className="primary small danger-fill" onClick={() => { setConfirming(null); p.onRemove(a); }}>Remove</button>
                  </span>
                </div>
              ) : isWaiting ? (
                <div className="cx-panel cx-waiting">
                  <span className="cx-wait-text"><span className="tk-spin" aria-hidden="true"><Icon name="refresh" size={14} /></span>Finish signing in on GitHub in your browser. <b className="cx-time">{countdown(WAIT_MS - (now - p.waiting!.startedAt))} left</b>.</span>
                  <span className="cx-panel-actions">
                    <button type="button" className="rp-link rp-switch" onClick={() => p.onDeviceCode(a)}>Use a device code instead</button>
                    <button type="button" className="ghost small" onClick={p.onCancelWait}>Cancel</button>
                  </span>
                </div>
              ) : isDevice ? (
                <div className="cx-panel cx-waiting" role="status">
                  <span className="cx-wait-text">Type this code on GitHub, then click Authorize: <strong className="cx-code">{p.device!.code}</strong>. This page updates by itself when you are done.</span>
                  <span className="cx-panel-actions"><a className="rp-link" href={p.device!.url} target="_blank" rel="noreferrer noopener">Open github.com/login/device</a></span>
                </div>
              ) : fail ? (
                <div className="cx-panel cx-failed" role="alert">
                  <span className="cx-wait-text"><Icon name="alert" size={14} />{fail.text}</span>
                  <span className="cx-panel-actions"><button type="button" className="rp-link rp-switch" onClick={() => p.onDeviceCode(a)}>Use a device code instead</button></span>
                </div>
              ) : stuck ? (
                <div className="cx-panel cx-quiet"><button type="button" className="rp-link rp-switch" onClick={() => p.onDeviceCode(a)}>Use a device code instead</button></div>
              ) : null;
              return (
                <AccountRow
                  key={a.id}
                  initials={initials(a.externalAccount ?? a.label)}
                  ring={ring}
                  primary={name}
                  state={<span className={`cx-state ${STATE_TONE[st]}`}><Icon name={STATE_ICON[st]} size={14} />{STATE_TEXT[st]}</span>}
                  meta={`${signedIn && a.externalAccount ? `${a.label} · ` : ''}${scope}`}
                  dim={st === 'paused'}
                  action={stuck && !isWaiting ? (
                    <button type="button" className="primary" disabled={confirming === a.id} onClick={() => p.onSignIn(a)}>{st === 'failed' ? 'Try again' : 'Sign in with browser'}<Icon name="arrowOut" size={14} /></button>
                  ) : undefined}
                  controls={
                    <>
                      <Switch checked={a.enabled && signedIn} disabled={!signedIn} hint="Sign in to turn this on" label="Allow JARVIS to use this account" onChange={(on) => p.onToggle(a, on)} />
                      <RowMenu label={`More actions for ${a.label}`} items={items} />
                    </>
                  }
                  panel={panel}
                />
              );
            })}
          </ul>
          <button type="button" className="ghost cx-add" disabled={p.waiting !== null} title={p.waiting ? 'Finish or cancel the current sign-in first' : undefined} onClick={p.onAddAccount}><Icon name="plus" size={14} /> Add account</button>

          <div className="cx-label">Repositories in {ws}</div>
          <div className="cx-repos">
            <span className="cx-repos-ico" aria-hidden="true"><Icon name="develop" size={18} /></span>
            <span className="cx-repos-text">
              {p.repos === null ? <span className="cx-muted">{'Looking…'}</span> : p.repos.length === 0 ? (
                <><b>No repositories in {ws} yet</b><span className="cx-muted">Add one in Develop.</span></>
              ) : (
                <>
                  <b>{p.repos.length} {p.repos.length === 1 ? 'repository' : 'repositories'}</b>
                  <span className="cx-chips">
                    {repoChips(p.repos.map((r) => r.name)).shown.map((n) => <span key={n} className="rp-chip rp-chip-quiet cx-repo-chip" title={n}>{n}</span>)}
                    {repoChips(p.repos.map((r) => r.name)).more > 0 && <span className="rp-chip rp-chip-quiet">+{repoChips(p.repos.map((r) => r.name)).more} more</span>}
                  </span>
                </>
              )}
            </span>
            {p.repos !== null && (p.repos.length === 0
              ? <button type="button" className="primary small cx-door" onClick={p.onAddRepository}>Add a repository<Icon name="arrowOut" size={14} /></button>
              : <button type="button" className="ghost small cx-door" onClick={p.onOpenDevelop}>Add or manage in Develop<Icon name="arrowOut" size={14} /></button>)}
          </div>
        </>
      )}
    </ConnectionCard>
  );
}
