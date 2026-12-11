/**
 * A repository needs a login: the same thing a terminal would ask for. The login is handed to the computer's own git credential helper (by
 * the server), which is where a terminal login goes, so later git commands in the background find it. This form never keeps what is typed:
 * the token is cleared the moment it is sent, and again after every attempt.
 */
import { useEffect, useId, useRef, useState } from 'react';
import type { Access } from '../use-repo-add.ts';
import { canSignInWithBrowser, hostLabel } from '../repo-add.ts';
import { Icon } from './Icon.tsx';

export function GitSignIn({ access, signing, browsing, error, onSignIn, onBrowser, onCancelBrowser, onRecheck }: {
  access: Access; signing: boolean; browsing: boolean; error: string | null; onSignIn: (username: string, password: string) => Promise<boolean>;
  onBrowser: () => Promise<boolean>; onCancelBrowser: () => void; onRecheck: () => void;
}) {
  const id = useId();
  const [username, setUsername] = useState('');
  const [secret, setSecret] = useState('');
  const [shown, setShown] = useState(false);
  const user = useRef<HTMLInputElement>(null);
  const token = useRef<HTMLInputElement>(null);
  const github = access.host === 'github.com';
  const browser = canSignInWithBrowser(access.host);
  const name = hostLabel(access.host);
  /** On a host with a sign-in page that is the way in; a username and password or token is the other way, one click away. */
  const [manual, setManual] = useState(!browser);
  const continueBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (manual) user.current?.focus(); else continueBtn.current?.focus(); }, [manual]);
  // Back from the browser without finishing (cancelled or failed): put the cursor on the way forward.
  useEffect(() => { if (!browsing && !manual && error) continueBtn.current?.focus(); }, [browsing, manual, error]);
  // After a failed attempt the fields are enabled again: put the cursor back in the (now empty) token field.
  useEffect(() => { if (!signing && error) token.current?.focus(); }, [signing, error]);

  async function submit() {
    if (signing || !username.trim() || !secret) return;
    const typed = secret;
    setSecret('');
    setShown(false);
    await onSignIn(username.trim(), typed);
  }
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); void submit(); }
  };

  if (!access.helper) {
    return (
      <div className="rp-signin" role="group" aria-labelledby={`${id}-h`} aria-live="polite">
        <div id={`${id}-h`} className="rp-signin-title"><Icon name="alert" size={15} /> This computer can't save a git login yet</div>
        <p className="rp-signin-body">No git credential helper is set up here, so JARVIS has nowhere to keep a login. Set one up (Git for Windows includes one), or sign in once in a terminal with <code>git clone</code>, then check again.</p>
        <button type="button" className="ghost small" onClick={onRecheck}>Check again</button>
      </div>
    );
  }

  if (browser && browsing) {
    return (
      <div className="rp-signin" role="group" aria-labelledby={`${id}-h`} aria-live="polite">
        <div id={`${id}-h`} className="rp-signin-title"><Icon name="approvals" size={15} /> Sign in to {name} to read this repository</div>
        <p className="rp-waiting" role="status"><span className="tk-spin"><Icon name="refresh" size={14} /></span> Finish signing in on {name} in your browser. This page continues by itself when you're done.</p>
        <p className="rp-signin-note">Nothing opened? Stop waiting and try again. This gives up after 3 minutes.</p>
        <div className="rp-actions"><button type="button" className="ghost" onClick={onCancelBrowser}>Stop waiting</button></div>
      </div>
    );
  }

  if (browser && !manual) {
    return (
      <div className="rp-signin" role="group" aria-labelledby={`${id}-h`} aria-live="polite">
        <div id={`${id}-h`} className="rp-signin-title"><Icon name="approvals" size={15} /> Sign in to {name} to read this repository</div>
        {error && <div className="rp-error" role="alert"><Icon name="alert" size={14} /> {error}</div>}
        {!error && <p className="rp-signin-body">Opens {name}'s sign-in page in your default browser. Come back here when you're done. Your computer remembers the sign-in, and JARVIS never sees your password.</p>}
        <div className="rp-actions">
          <button ref={continueBtn} type="button" className="primary small" onClick={() => void onBrowser()}>{error ? 'Try again in browser' : 'Continue in browser'} <Icon name="external" size={13} /></button>
        </div>
        <button type="button" className="rp-link rp-switch" aria-expanded={false} onClick={() => setManual(true)}>Use a username and password or token instead</button>
      </div>
    );
  }

  return (
    <div className="rp-signin" role="group" aria-labelledby={`${id}-h`} aria-live="polite" onKeyDown={onKey}>
      <div id={`${id}-h`} className="rp-signin-title"><Icon name="approvals" size={15} /> Sign in to {github ? 'GitHub' : access.host} to read this repository</div>
      <p className="rp-signin-body">{github ? 'Use your GitHub username and a personal access token as the password. GitHub no longer accepts account passwords for git.' : `Use the username and password, or an access token, for ${access.host}.`}</p>
      <label className="rp-field">Username
        <input ref={user} type="text" value={username} disabled={signing} onChange={(e) => setUsername(e.target.value)} placeholder="your-username" autoComplete="username" autoCapitalize="off" spellCheck={false} />
      </label>
      <label className="rp-field">Password or token
        <span className="rp-secret">
          <input ref={token} type={shown ? 'text' : 'password'} value={secret} disabled={signing} onChange={(e) => setSecret(e.target.value)} placeholder={github ? 'ghp_… or github_pat_…' : 'Password or access token'}
            autoComplete="off" spellCheck={false} aria-invalid={error ? true : undefined} aria-describedby={`${id}-note`} />
          <button type="button" className="rp-eye" aria-pressed={shown} aria-label={shown ? 'Hide password' : 'Show password'} title={shown ? 'Hide' : 'Show'} onClick={() => setShown(!shown)}>{shown ? 'Hide' : 'Show'}</button>
        </span>
      </label>
      <div id={`${id}-note`} className="rp-signin-note">Used only to read this repository. Saved in your computer's credential store, the same place a terminal login goes. JARVIS doesn't keep it.</div>
      {error && <div className="rp-error" role="alert"><Icon name="alert" size={14} /> {error}</div>}
      <div className="rp-actions">
        <button type="button" className="primary small" aria-busy={signing} disabled={signing || !username.trim() || !secret} onClick={() => void submit()}>
          {signing ? <><span className="tk-spin"><Icon name="refresh" size={14} /></span> Signing in…</> : 'Sign in and read repository'}
        </button>
        {browser && <button type="button" className="rp-link rp-switch" aria-expanded onClick={() => { setManual(false); }}>Sign in with browser instead</button>}
        {github && <a className="rp-link" href="https://github.com/settings/tokens" target="_blank" rel="noreferrer noopener">Create a token <Icon name="external" size={12} /></a>}
      </div>
    </div>
  );
}
