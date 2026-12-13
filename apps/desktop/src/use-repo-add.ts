/**
 * Adding a repository, one flow for every screen: choose where it comes from (a folder on this computer, or a link JARVIS copies into
 * its own folder), let JARVIS read its branches, choose the branch work starts from, add. Reading happens when the owner leaves the
 * field (or presses Enter), never on every keystroke. Cancelling stops a copy that is in progress.
 *
 * A repository that needs a login is not an error: it asks for one (like a terminal would). The login goes to the computer's own git
 * credential helper through the server; this hook never keeps it, and the form that collects it clears it as soon as it is sent.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Api, ApiError, type DevRepoEntry, type RepoInspect } from './api.ts';
import { friendlyError } from './errors.ts';
import { cleanPath, errorInfo, loginFailure, nameFromPath, repoAddError } from './repo-add.ts';

export type RepoSource = 'folder' | 'url';
export type Reading = 'idle' | 'checking' | 'ready' | 'error';
/** A host that needs a login before the repository can be read, and whether this computer can save one. */
export interface Access { host: string; helper: boolean }

const KEY = 'jarvis.repoSource';
const remembered = (): RepoSource => { try { return localStorage.getItem(KEY) === 'url' ? 'url' : 'folder'; } catch { return 'folder'; } };
const remember = (s: RepoSource): void => { try { localStorage.setItem(KEY, s); } catch { /* not remembered */ } };

const raw = (e: unknown): string => (e instanceof ApiError || e instanceof Error ? e.message : String(e));
const message = (e: unknown): string => repoAddError(friendlyError(raw(e)));
const aborted = (e: unknown): boolean => e instanceof DOMException && e.name === 'AbortError';

export function useRepoAdd(api: Api, onAdded: (repo: DevRepoEntry) => void, workspaceId?: string | undefined) {
  const [source, setSourceState] = useState<RepoSource>(remembered);
  const [location, setLocationText] = useState('');
  const [reading, setReading] = useState<Reading>('idle');
  const [found, setFound] = useState<RepoInspect | null>(null);
  const [branch, setBranch] = useState('');
  /** Branches the owner made, found after the branch list is shown (it takes longer); null while looking. */
  const [mine, setMine] = useState<string[] | null>(null);
  const minePending = useRef<AbortController | null>(null);
  const [nameEdited, setNameEdited] = useState<string | null>(null);
  const [checks, setChecks] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [access, setAccess] = useState<Access | null>(null);
  const [signing, setSigning] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  /** Waiting for the owner to finish signing in on the host's page. */
  const [browsing, setBrowsing] = useState(false);
  /** After a good login: "Signed in to github.com." until the repository has been read. */
  const [notice, setNotice] = useState<string | null>(null);
  const call = useRef<AbortController | null>(null);
  const login = useRef<AbortController | null>(null);
  const seq = useRef(0);
  useEffect(() => () => { call.current?.abort(); login.current?.abort(); minePending.current?.abort(); }, []);

  const name = nameEdited ?? (found?.name ?? nameFromPath(location));
  const target = (): { path?: string; url?: string } => (source === 'url' ? { url: location.trim() } : { path: cleanPath(location) });

  const clearAccess = () => { login.current?.abort(); setAccess(null); setLoginError(null); setSigning(false); setBrowsing(false); setNotice(null); };
  const forget = () => { call.current?.abort(); minePending.current?.abort(); setMine(null); seq.current += 1; setReading('idle'); setFound(null); setBranch(''); setError(null); setBusy(false); clearAccess(); };

  const setSource = (s: RepoSource) => { if (s === source) return; remember(s); setSourceState(s); setLocationText(''); setNameEdited(null); forget(); };
  const setLocation = (v: string) => { setLocationText(v); if (reading !== 'idle' || error || access) forget(); };

  /** A failure: a login that is needed asks for one; anything else is an error in plain words. */
  const fail = (e: unknown): void => {
    const info = errorInfo(raw(e));
    if (info.code === 'needs_access' && info.details?.host) { setAccess({ host: info.details.host, helper: info.details.helper ?? true }); setError(null); return; }
    setError(message(e));
  };

  /** Read the branches. Called when the owner leaves the field or presses Enter. */
  const check = useCallback(async () => {
    const t = source === 'url' ? { url: location.trim() } : { path: cleanPath(location) };
    if (!t.url && !t.path) return;
    call.current?.abort();
    const ac = new AbortController();
    call.current = ac;
    const mine = ++seq.current;
    setReading('checking');
    setError(null);
    setAccess(null);
    try {
      const info = await api.inspectRepo(t, ac.signal);
      if (mine !== seq.current) return;
      if (t.path) setLocationText(t.path); // quotes from "Copy as path" and stray spaces are tidied away
      setFound(info);
      setBranch(info.defaultBranch ?? info.branches[0] ?? '');
      setReading('ready');
      // Which branches are the owner's comes a moment later; the list is usable meanwhile.
      minePending.current?.abort();
      const m = new AbortController();
      minePending.current = m;
      setMine(null);
      api.repoMine(t, m.signal).then((r) => { if (mine === seq.current && !m.signal.aborted) setMine(r.mine); }, () => { if (mine === seq.current && !m.signal.aborted) setMine([]); });
    } catch (e) {
      if (mine !== seq.current || aborted(e)) return;
      setFound(null);
      setReading('error');
      fail(e);
    }
  }, [api, source, location]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Sign in for the host that asked, then read the repository again. The password is passed straight on and never kept here. */
  async function signIn(username: string, password: string): Promise<boolean> {
    if (!access || signing || source !== 'url') return false;
    setSigning(true);
    setLoginError(null);
    try {
      await api.gitLogin({ host: access.host, username, password, url: location.trim() });
      const host = access.host;
      clearAccess();
      setNotice(`Signed in to ${host}.`);
      await check();
      return true;
    } catch (e) {
      const info = errorInfo(raw(e));
      setLoginError(loginFailure(access.host, info.code, info.message));
      setSigning(false);
      return false;
    }
  }

  /** Sign in through the host's own page (the computer's credential helper opens it), then read the repository again. Nothing secret passes through here. */
  async function signInWithBrowser(): Promise<boolean> {
    if (!access || signing || browsing || source !== 'url') return false;
    const ac = new AbortController();
    login.current = ac;
    setBrowsing(true);
    setLoginError(null);
    const host = access.host;
    try {
      await api.gitBrowserLogin({ host, url: location.trim() }, ac.signal);
      if (ac.signal.aborted) return false;
      clearAccess();
      setNotice(`Signed in to ${host}.`);
      await check();
      return true;
    } catch (e) {
      if (aborted(e) || ac.signal.aborted) return false;
      { const info = errorInfo(raw(e)); setLoginError(loginFailure(host, info.code, info.message)); }
      setBrowsing(false);
      return false;
    }
  }

  /** Stop waiting for the browser sign-in. */
  const cancelBrowser = () => { login.current?.abort(); setBrowsing(false); setLoginError(null); };

  /** Add it. Resolves to the new repository, or undefined when it failed (the reason is in `error`). */
  async function submit(): Promise<DevRepoEntry | undefined> {
    if (busy || reading !== 'ready' || !branch) return undefined;
    const ac = new AbortController();
    call.current = ac;
    setBusy(true);
    setError(null);
    try {
      const repo = await api.addRepoFrom({
        source, ...target(), ...(workspaceId ? { workspaceId } : {}), name: name.trim(), sourceBranch: branch, checks: checks.split(',').map((c) => c.trim()).filter(Boolean),
      }, ac.signal);
      onAdded(repo);
      reset();
      return repo;
    } catch (e) {
      if (!aborted(e)) fail(e);
      setBusy(false);
      return undefined;
    }
  }

  /** Stop what is in progress (reading or copying) and keep what was typed. */
  const stop = () => { call.current?.abort(); seq.current += 1; setBusy(false); setReading((r) => (r === 'checking' ? 'idle' : r)); };

  const reset = () => { call.current?.abort(); minePending.current?.abort(); setMine(null); seq.current += 1; setLocationText(''); setNameEdited(null); setChecks(''); setReading('idle'); setFound(null); setBranch(''); setError(null); setBusy(false); clearAccess(); };

  return { source, setSource, location, setLocation, reading, found, branch, setBranch, mine, loadingMine: reading === 'ready' && mine === null, name, setName: (v: string) => setNameEdited(v), checks, setChecks, busy, error, access, signing, browsing, loginError, notice, signIn, signInWithBrowser, cancelBrowser, check, submit, stop, reset };
}

export type RepoAdd = ReturnType<typeof useRepoAdd>;
