/**
 * The connection card for Gmail, Google Calendar and Slack: the same card as GitHub (one status, an identity row per account, one filled
 * button only when it unblocks the owner, rare actions in a menu, inline confirm for removing). What differs between apps is passed in.
 */
import { useState } from 'react';
import type { IntegrationAccount } from '../api.ts';
import { STATE_TEXT, initials, rollup, rowState, scopeText, type RowState, type Tone } from '../connection-state.ts';
import { AccountRow, ConnectionCard, StatusChip, Switch } from './Connection.tsx';
import { Icon } from './Icon.tsx';
import { RowMenu, type MenuItem } from './RowMenu.tsx';

const STATE_ICON: Record<RowState, 'check' | 'alert' | 'clock' | 'slash'> = { 'signed-in': 'check', paused: 'slash', 'needs-sign-in': 'alert', 'needs-attention': 'alert', waiting: 'clock', failed: 'alert' };
const STATE_TONE: Record<RowState, Tone> = { 'signed-in': 'success', paused: 'neutral', 'needs-sign-in': 'warning', 'needs-attention': 'warning', waiting: 'info', failed: 'danger' };
const MARK = { gmail: 'mail', 'google-calendar': 'today', slack: 'chat' } as const;

export interface AppCardProps {
  app: { id: string; name: string; blurb: string };
  accounts: readonly IntegrationAccount[];
  nameOf: (workspaceId: string) => string;
  /** Work or personal as the owner should read it (follows the workspaces the account is limited to). */
  kindOf: (a: IntegrationAccount) => 'work' | 'personal';
  /** The account whose browser sign-in is open. */
  signingId: string | null;
  /** What to say while it is open. */
  signingHint: string;
  /** The main button when an account needs signing in ("Sign in", "Connect Slack"). */
  connectLabel: string;
  /** App keys (the owner's own OAuth app); null when there are none to change. */
  onAppKeys: (() => void) | null;
  onSignIn: (a: IntegrationAccount) => void;
  onCancelWait: () => void;
  onToggle: (a: IntegrationAccount, enabled: boolean) => void;
  onRemove: (a: IntegrationAccount) => void;
  onAdd: () => void;
  /** Try the connection with a real read (Gmail, Slack only). */
  onTest?: ((a: IntegrationAccount) => void) | undefined;
  test: { id: string; text: string } | null;
  onClearTest: () => void;
  /** Paste a token instead of signing in (Slack only). */
  onSaveToken?: ((a: IntegrationAccount, token: string) => Promise<void>) | undefined;
}

export function AppCard(p: AppCardProps) {
  const [confirming, setConfirming] = useState<string | null>(null);
  const [tokenFor, setTokenFor] = useState<string | null>(null);
  const [token, setToken] = useState('');
  const mark = MARK[p.app.id as keyof typeof MARK] ?? 'connections';
  const chip = rollup(p.accounts.map((a) => ({ status: a.status, enabled: a.enabled })), p.signingId !== null && p.accounts.some((a) => a.id === p.signingId), p.app.name);

  return (
    <ConnectionCard
      label={p.app.name}
      mark={<Icon name={mark} size={20} />}
      title={p.app.name}
      value={p.app.blurb}
      chip={<StatusChip tone={chip.tone} icon={chip.icon} live>{chip.label}</StatusChip>}
      menu={p.onAppKeys ? <RowMenu label={`More about ${p.app.name}`} items={[{ id: 'keys', label: 'App keys', onSelect: p.onAppKeys }]} /> : undefined}
    >
      {p.accounts.length === 0 ? (
        <div className="cx-empty">
          <p>Connect a {p.app.name} account so JARVIS can use it. It always asks before sending or posting anything.</p>
          <button type="button" className="primary" onClick={p.onAdd}>Connect {p.app.name}</button>
        </div>
      ) : (
        <>
          <div className="cx-label">Accounts</div>
          <ul className="cx-accts">
            {p.accounts.map((a) => {
              const isWaiting = p.signingId === a.id;
              const st = rowState(a, { waiting: isWaiting, failed: false });
              const signedIn = a.status === 'connected';
              const kind = p.kindOf(a);
              const stuck = (st === 'needs-sign-in' || st === 'needs-attention') && !isWaiting;
              const above: MenuItem[] = [
                ...(signedIn && !isWaiting ? [{ id: 'again', label: 'Sign in again', onSelect: () => p.onSignIn(a) }] : []),
                ...(signedIn && p.onTest ? [{ id: 'test', label: 'Test the connection', onSelect: () => p.onTest!(a) }] : []),
                ...(p.onSaveToken ? [{ id: 'token', label: 'Paste a token instead', onSelect: () => { setTokenFor(a.id); setToken(''); } }] : []),
              ];
              const items: MenuItem[] = [...above, { id: 'remove', label: 'Remove account', danger: true, divider: above.length > 0, onSelect: () => setConfirming(a.id) }];
              const testHere = p.test && p.test.id === a.id ? p.test : null;
              const panel = confirming === a.id ? (
                <div className="cx-panel cx-confirm" role="alertdialog" aria-label={`Remove ${a.label}`} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setConfirming(null); } }}>
                  <span>Remove {a.label}? JARVIS will stop using it. You can add it again.</span>
                  <span className="cx-panel-actions">
                    <button type="button" className="ghost small" autoFocus onClick={() => setConfirming(null)}>Cancel</button>
                    <button type="button" className="primary small danger-fill" onClick={() => { setConfirming(null); p.onRemove(a); }}>Remove</button>
                  </span>
                </div>
              ) : tokenFor === a.id && p.onSaveToken ? (
                <form className="cx-panel cx-token" onSubmit={(e) => { e.preventDefault(); void p.onSaveToken!(a, token).then(() => { setTokenFor(null); setToken(''); }).catch(() => {}); }}
                  onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setTokenFor(null); } }}>
                  <label className="cx-token-field">
                    <span>Slack token (xoxp-… from an app with the JARVIS scopes). It is checked with Slack and stored encrypted.</span>
                    <input type="password" autoComplete="off" autoFocus value={token} onChange={(e) => setToken(e.target.value)} placeholder="xoxp-…" aria-label="Slack token" />
                  </label>
                  <span className="cx-panel-actions">
                    <button type="button" className="ghost small" onClick={() => setTokenFor(null)}>Cancel</button>
                    <button type="submit" className="primary small" disabled={!token.trim()}>Save token</button>
                  </span>
                </form>
              ) : isWaiting ? (
                <div className="cx-panel cx-waiting" role="status">
                  <span className="cx-wait-text"><span className="tk-spin" aria-hidden="true"><Icon name="refresh" size={14} /></span>{p.signingHint}</span>
                  <span className="cx-panel-actions"><button type="button" className="ghost small" onClick={p.onCancelWait}>Cancel</button></span>
                </div>
              ) : testHere ? (
                <div className="cx-panel cx-test" role="status">
                  <pre className="cx-test-out">{testHere.text}</pre>
                  <span className="cx-panel-actions"><button type="button" className="ghost small" onClick={p.onClearTest}>Close</button></span>
                </div>
              ) : null;
              return (
                <AccountRow
                  key={a.id}
                  initials={initials(a.label)}
                  ring={kind}
                  primary={a.label}
                  state={<span className={`cx-state ${STATE_TONE[st]}`}><Icon name={STATE_ICON[st]} size={14} />{STATE_TEXT[st]}</span>}
                  meta={`${a.externalAccount ? `${a.externalAccount} · ` : ''}${scopeText({ kind, workspaceIds: a.workspaceIds }, p.nameOf)}`}
                  dim={st === 'paused'}
                  action={stuck ? <button type="button" className="primary" disabled={confirming === a.id} onClick={() => p.onSignIn(a)}>{p.connectLabel}<Icon name="arrowOut" size={14} /></button> : undefined}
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
          <button type="button" className="ghost cx-add" disabled={p.signingId !== null} title={p.signingId ? 'Finish or cancel the current sign-in first' : undefined} onClick={p.onAdd}><Icon name="plus" size={14} /> Add account</button>
        </>
      )}
    </ConnectionCard>
  );
}
