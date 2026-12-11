/**
 * "Add a repository": one panel for every screen. Where it comes from (a folder on this computer, or a link JARVIS copies into its own
 * folder), then the branch work starts from, then one button. The branch is only asked for once JARVIS has read the repository.
 */
import { useId, useRef } from 'react';
import type { RepoAdd, RepoSource } from '../use-repo-add.ts';
import { BranchSelect } from './BranchSelect.tsx';
import { GitSignIn } from './GitSignIn.tsx';
import { Icon } from './Icon.tsx';

const SOURCES: { id: RepoSource; label: string; full: string }[] = [{ id: 'folder', label: 'Folder', full: 'Folder on this computer' }, { id: 'url', label: 'Link', full: 'Link to a git repository' }];

export function RepoAddPanel({ add, onClose, withChecks = false, panelRef, inputRef, workspaceName }: {
  add: RepoAdd; onClose: () => void; withChecks?: boolean; panelRef?: React.Ref<HTMLDivElement>; inputRef?: React.Ref<HTMLInputElement>;
  /** Where the repository will belong: said in plain words under the title. */
  workspaceName?: string | undefined;
}) {
  const id = useId();
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const checking = add.reading === 'checking';
  const ready = add.reading === 'ready';
  const url = add.source === 'url';

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); add.stop(); onClose(); }
    else if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT' && !add.access) { e.preventDefault(); if (ready) void add.submit(); else void add.check(); }
  };
  const moveTab = (e: React.KeyboardEvent, i: number) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const next = (i + (e.key === 'ArrowRight' ? 1 : SOURCES.length - 1)) % SOURCES.length;
    add.setSource(SOURCES[next]!.id);
    tabs.current[next]?.focus();
  };

  return (
    <div ref={panelRef} className="rp-add" role="group" aria-labelledby={`${id}-h`} onKeyDown={onKey}>
      <div className="rp-add-head">
        <div id={`${id}-h`} className="rp-add-title">Add a repository</div>
        <button type="button" className="rp-close" aria-label="Close: don't add a repository" title="Close" onClick={() => { add.stop(); onClose(); }}>×</button>
      </div>
      {workspaceName && <div className="rp-adds">Adds to <b>{workspaceName}</b></div>}
      <div className="rp-seg" role="radiogroup" aria-label="Where the repository is">
        {SOURCES.map((s, i) => (
          <button key={s.id} ref={(el) => { tabs.current[i] = el; }} type="button" role="radio" aria-label={s.full} title={s.full} aria-checked={add.source === s.id} tabIndex={add.source === s.id ? 0 : -1} disabled={add.busy}
            className={`rp-seg-btn${add.source === s.id ? ' on' : ''}`} onClick={() => add.setSource(s.id)} onKeyDown={(e) => moveTab(e, i)}>{s.label}</button>
        ))}
      </div>
      <label className="rp-field">{url ? 'Repository link' : 'Folder'}
        <input ref={inputRef} type="text" value={add.location} disabled={add.busy} onChange={(e) => add.setLocation(e.target.value)} onBlur={() => { if (add.reading === 'idle' && add.location.trim()) void add.check(); }}
          placeholder={url ? 'https://github.com/owner/name' : 'C:\\Code\\my-project'} aria-invalid={add.error ? true : undefined} aria-describedby={add.error ? `${id}-err` : `${id}-help`} spellCheck={false} autoComplete="off" />
      </label>
      {!add.error && !add.access && <div id={`${id}-help`} className="rp-help muted small">{url ? "JARVIS keeps its own copy. You don't choose a folder." : 'A folder that is a git repository. Paste the full path.'}</div>}
      <div className="rp-status" aria-live="polite">{add.notice && <span className="rp-ok"><Icon name="check" size={14} /> {add.notice}</span>}{checking && <span className="rp-checking"><span className="tk-spin"><Icon name="refresh" size={14} /></span> Reading branches…</span>}</div>
      {add.access ? <GitSignIn access={add.access} signing={add.signing} browsing={add.browsing} error={add.loginError} onSignIn={add.signIn} onBrowser={add.signInWithBrowser} onCancelBrowser={add.cancelBrowser} onRecheck={() => void add.check()} />
        : add.error && <div id={`${id}-err`} className="rp-error" role="alert"><Icon name="alert" size={14} /> {add.error}</div>}
      {ready && add.found && (
        <>
          <div className="rp-field">
            <span id={`${id}-bl`}>Source branch</span>
            <BranchSelect branches={add.found.branches} value={add.branch} defaultBranch={add.found.defaultBranch} mine={add.mine ?? undefined} loadingMine={add.loadingMine} onChange={add.setBranch} label="Source branch" disabled={add.busy} />
            <span className="rp-help muted small">Working branches and worktrees are cut from this branch.</span>
          </div>
          <label className="rp-field">Name
            <input type="text" value={add.name} disabled={add.busy} onChange={(e) => add.setName(e.target.value)} placeholder="Filled in from the repository" autoComplete="off" />
          </label>
          {withChecks && (
            <label className="rp-field">Checks (optional)
              <input type="text" value={add.checks} disabled={add.busy} onChange={(e) => add.setChecks(e.target.value)} placeholder="Comma separated, e.g. pnpm test" autoComplete="off" />
            </label>
          )}
        </>
      )}
      {!add.access && <div className="rp-actions">
        <button type="button" className="primary small" aria-busy={add.busy} disabled={add.busy || !ready || !add.branch} onClick={() => void add.submit()}>
          {add.busy ? <><span className="tk-spin"><Icon name="refresh" size={14} /></span> {url ? 'Cloning…' : 'Adding…'}</> : 'Add repository'}
        </button>
        {!ready && !checking && add.location.trim() && <span className="muted small">Press Enter to read it.</span>}
      </div>}
    </div>
  );
}
