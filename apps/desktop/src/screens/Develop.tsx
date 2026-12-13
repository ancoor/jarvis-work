/**
 * Develop (spec Module 09): give coding jobs to Claude Code. Each job has its own number (like #128), its own
 * separate copy of the repository (a git worktree) and its own conversation, and several can run at once. When
 * an agent is stuck it asks you here, by job number. JARVIS then runs the checks itself and has two separate
 * reviews read the change. Nothing leaves this computer until you open a pull request from a ready task.
 * You can also ask about a task by its id in Chat ("what is the status of task 128?").
 */
import { ConfirmButton } from '../components/ConfirmInline.tsx';
import { useEffect, useRef, useState } from 'react';
import { Api, type DevRepoEntry, type DevTask, type GithubRepoItem } from '../api.ts';
import { friendlyError } from '../errors.ts';
import { useRepoAdd } from '../use-repo-add.ts';
import { RepoAddPanel } from '../components/RepoAddPanel.tsx';
import { RepoSelect } from '../components/RepoSelect.tsx';
import { Icon } from '../components/Icon.tsx';
import { orientationLine, rtkLine } from '../task-completion.ts';
import { BriefEditor } from '../components/BriefEditor.tsx';
import { ScreenshotStrip, useScreenshots } from '../components/Screenshots.tsx';
import { ACCEPT_ALL, EMPTY_BRIEF, START_BUILDING, briefFromStored, briefProblem, briefToWire, isStartQuestion, looksLikeRound, type BriefSections } from '../brief.ts';

/** The first line of a question, cut short: a round of questions is long, and this is only a pointer to it. */
const firstLine = (q?: string): string => { const l = (q ?? '').split('\n').find((x) => x.trim()) ?? ''; return l.length > 140 ? l.slice(0, 140) + '…' : l; };
const errText = (e: unknown): string => friendlyError(e instanceof Error ? e.message : String(e));
const LABEL: Record<DevTask['status'], string> = { working: 'Working', needs_input: 'Needs your input', ready: 'Ready', needs_work: 'Needs work', failed: 'Failed', cancelled: 'Cancelled', discarded: 'Discarded', pr_opened: 'Pull request opened' };
const PHASE: Record<DevTask['phase'], string> = { setup: 'Installing packages', agent: 'Claude Code is working', checks: 'Running the checks', review: 'Reviewing the change', compacting: 'Compacting the memory of this task so it stays fast and cheap', handoff: 'Handing over to a fresh Claude session (nothing is lost)', done: '' };
const when = (iso: string): string => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export function Develop({ api, workspaceId, workspaceName, startWithAdd = false, onStartHandled }: {
  api: Api; workspaceId?: string | undefined; workspaceName?: string | undefined;
  /** Open the add panel with the link field ready (the Connections door to the one add flow). */
  startWithAdd?: boolean; onStartHandled?: () => void;
}) {
  const [tasks, setTasks] = useState<DevTask[]>([]);
  const [repos, setRepos] = useState<DevRepoEntry[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  /** The form is open at once when there is nothing yet; afterwards it is one button. */
  const showNew = newOpen || tasks.length === 0;
  const [repoId, setRepoId] = useState('');
  const [title, setTitle] = useState('');
  const [brief, setBrief] = useState<BriefSections>(EMPTY_BRIEF);
  const [grill, setGrill] = useState(true);
  const [editing, setEditing] = useState<{ id: string; brief: BriefSections } | null>(null);
  const newShots = useScreenshots(api);
  const replyShots = useScreenshots(api);
  const editShots = useScreenshots(api);
  const [addOpen, setAddOpen] = useState(false);
  const repoAdd = useRepoAdd(api, (r) => { setRepos((list) => [...list.filter((x) => x.id !== r.id), r]); setRepoId(r.id); setAddOpen(false); }, workspaceId);
  const [reply, setReply] = useState('');
  const addInput = useRef<HTMLInputElement>(null);
  /** A repository that was just kept in one workspace: said once, with a way back. Cleared when the workspace changes. */
  const [moved, setMoved] = useState<{ id: string; name: string } | null>(null)
  // Another workspace has other repositories: whatever was half-typed or open belongs to the old one.
  useEffect(() => { repoAdd.reset(); setAddOpen(false); setGhOpen(false); setMoved(null); }, [workspaceId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!startWithAdd) return;
    repoAdd.setSource('url');
    setAddOpen(true);
    onStartHandled?.();
    setTimeout(() => addInput.current?.focus(), 80);
  }, [startWithAdd]); // eslint-disable-line react-hooks/exhaustive-deps
  // Adding a repository from a connected GitHub account
  const [ghAccounts, setGhAccounts] = useState<{ id: string; label: string }[]>([]);
  const [ghOpen, setGhOpen] = useState(false);
  const [ghAccount, setGhAccount] = useState('');
  const [ghRepos, setGhRepos] = useState<GithubRepoItem[] | null>(null);
  const [ghFilter, setGhFilter] = useState('');
  const [ghPick, setGhPick] = useState<GithubRepoItem | null>(null);
  const [ghMode, setGhMode] = useState<'clone' | 'link'>('clone');
  const [ghPath, setGhPath] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [diff, setDiff] = useState<{ id: string; text: string; truncated: boolean } | null>(null);

  const load = () => {
    api.devTasks().then(setTasks).catch((e) => setError(errText(e)));
    api.devRepos(workspaceId).then((r) => { setRepos(r); setRepoId((cur) => (cur && r.some((x) => x.id === cur) ? cur : r[0]?.id || '')); }).catch(() => {});
    api.integrationAccounts().then((a) => { const g = a.filter((x) => x.app === 'github' && x.status === 'connected' && x.enabled).map((x) => ({ id: x.id, label: x.label })); setGhAccounts(g); setGhAccount((c) => c || g[0]?.id || ''); }).catch(() => {});
  };
  useEffect(load, [workspaceId]); // eslint-disable-line react-hooks/exhaustive-deps
  const anyWorking = tasks.some((t) => t.status === 'working');
  useEffect(() => {
    if (!anyWorking) return;
    const h = setInterval(load, 4000);
    return () => clearInterval(h);
  }, [anyWorking]); // eslint-disable-line react-hooks/exhaustive-deps

  async function act(label: string, fn: () => Promise<unknown>) {
    if (busy) return;
    setBusy(label);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
      load();
    }
  }

  const sel = tasks.find((t) => t.id === open);
  const waiting = tasks.filter((t) => t.status === 'needs_input');
  const canTalk = sel && !['working', 'discarded', 'pr_opened', 'cancelled'].includes(sel.status);

  return (
    <div className="develop">
      <h1>Develop</h1>
      <div className="dv-intro">
        <p className="muted">Coding jobs are the work your coding agents (Claude Code) do for you. Each job runs in its own copy of your repository, so your own files are never touched.</p>
        <ol className="dv-flow" aria-label="How a coding job moves">
          <li><b>1 · Send it</b><span>Press <b>Build</b> on a to-do in Tasks, or start one with New coding job below.</span></li>
          <li><b>2 · It lands here</b><span>It gets a number like #128. The agent works, asks you its questions, and JARVIS runs the checks itself.</span></li>
          <li><b>3 · You decide</b><span>Review the change, then open the pull request. Ask Chat for the status of task 128 any time.</span></li>
        </ol>
      </div>
      <details className="dv-how"><summary>More about how it works</summary><p className="muted">It uses your signed-in Claude subscription (Paid or Smart mode) and several jobs can run at once. JARVIS runs the checks itself, because an agent saying "tests pass" is not proof, and two separate reviews read the change. In Chat you can ask about a job by its number, like "what is the status of task 128?" or "reply to job 128: use Postgres".</p></details>
      {error && <div className="error" role="alert">{error}</div>}

      {waiting.length > 0 && (
        <div className="claim" role="status">
          <strong>{waiting.length} coding job{waiting.length === 1 ? ' needs' : 's need'} your input</strong>
          {waiting.map((t) => <div key={t.id} className="dv-wait"><span><b>#{t.number} {t.title}</b> <span className="muted small">{firstLine(t.result.question)}</span></span><button type="button" className="primary small" onClick={() => setOpen(t.id)}>Answer</button></div>)}
        </div>
      )}

<section>
<h2>Coding jobs</h2>
      {tasks.length === 0 && <div className="muted">No coding jobs yet. Press Build on a to-do in Tasks, or start one with New coding job below.</div>}
      <ul className="task-list">
        {tasks.map((t) => (
          <li key={t.id} className="task-row">
            <code title="Ask Chat about it by this number">#{t.number}</code>
            <button className="ghost" onClick={() => setOpen(open === t.id ? null : t.id)} aria-pressed={open === t.id}>{t.title}</button>
            <span className={`badge ${t.status === 'needs_input' ? 'unverified' : t.status}`}>{LABEL[t.status]}</span>
            {t.status === 'working' && <span className="muted small">{PHASE[t.phase]}…</span>}
          </li>
        ))}
      </ul>

</section>
      {sel && (
        <section>
          <h2><code>#{sel.number}</code> {sel.title}</h2>
          <div className="muted small">{sel.repoPath} · branch {sel.branch}</div>
          {sel.error && <div className="error small">{sel.error}</div>}
          {(sel.result.attachments?.length ?? 0) > 0 && <div className="muted small">Screenshots the agent can see: {sel.result.attachments!.map((a) => a.name).join(', ')}</div>}

          <h3>Conversation</h3>
          {(sel.result.chat ?? []).map((m, i) => (
            <div key={i} className="claim"><strong>{m.role === 'owner' ? 'You' : m.role === 'system' ? 'JARVIS' : `Job #${sel.number}`}</strong> <span className="muted small">{when(m.at)}</span><pre className="tail" style={{ whiteSpace: 'pre-wrap' }}>{m.text}</pre></div>
          ))}
          {sel.status === 'working' && <div className="muted small" role="status" aria-live="polite">{(sel.phase === 'compacting' || sel.phase === 'handoff') && <span className="spinner" aria-hidden="true" />} {PHASE[sel.phase]}…</div>}
          {sel.result.session && <div className="muted small" title="Run this in the task folder to continue the same Claude conversation">Claude session <code>{sel.result.session.id}</code> · memory ≈ {Math.round(sel.result.session.contextTokens / 1000)}k tokens · compacted {sel.result.session.compactions}× · new session {sel.result.session.handoffs}× · resume with <code>claude --resume {sel.result.session.id}</code></div>}
          {sel.status === 'needs_input' && sel.result.question && (() => {
            const q = sel.result.question!;
            const lastAgent = [...(sel.result.chat ?? [])].reverse().find((m) => m.role === 'agent');
            const already = !!lastAgent && lastAgent.text.includes(q);
            return (
              <div className="claim" role="status">
                <strong>Waiting for you:</strong> {already ? 'answer the questions above.' : <pre className="tail" style={{ whiteSpace: 'pre-wrap' }}>{q}</pre>}
                <div className="row-end" style={{ justifyContent: 'flex-start', gap: 8, marginTop: 8 }}>
                  {looksLikeRound(q) && <button className="primary small" disabled={busy !== null} onClick={() => void act('msg', () => api.messageDevTask(sel.id, ACCEPT_ALL))}>Yes to all recommendations</button>}
                  {isStartQuestion(q) && <button className="primary small" disabled={busy !== null} onClick={() => void act('msg', () => api.messageDevTask(sel.id, START_BUILDING))}>Yes, start building</button>}
                </div>
              </div>
            );
          })()}
          {canTalk && (
            <div onPaste={replyShots.onPaste}>
              <textarea value={reply} onChange={(e) => setReply(e.target.value)} rows={2} aria-label={`Message to job ${sel.number}`} placeholder={sel.status === 'needs_input' ? 'Your answer…' : 'Ask for a change, or answer a question…'} />
              <ScreenshotStrip state={replyShots} label="Screenshots to send with your message" />
              <div className="row-end" style={{ justifyContent: 'flex-start', gap: 8 }}>
                <button className="primary" disabled={busy !== null || (!reply.trim() && replyShots.ids.length === 0)} onClick={() => void act('msg', async () => { await api.messageDevTask(sel.id, reply.trim(), replyShots.ids.length ? { attachmentIds: replyShots.ids } : {}); setReply(''); replyShots.clear(); })}>Send</button>
                {(sel.status === 'needs_work' || sel.status === 'failed') && <button className="ghost" disabled={busy !== null} onClick={() => void act('fix', () => api.messageDevTask(sel.id, ''))}>Ask it to fix the problems</button>}
              </div>
            </div>
          )}

          {canTalk && (
            <div>
              {editing?.id !== sel.id
                ? <button className="ghost small" disabled={busy !== null} onClick={() => setEditing({ id: sel.id, brief: briefFromStored(sel.result.brief?.sections ?? { goal: sel.title, requirements: sel.instructions }) })}>Edit the brief…</button>
                : (
                  <div className="claim" role="group" aria-label="Edit the brief">
                    <BriefEditor api={api} value={editing.brief} onChange={(b) => setEditing({ id: sel.id, brief: b })} shots={editShots} showGrill={false}
                      intro={"This is the brief the agent works from. Add details in any box ('More details' is for that), change what is wrong, or clear a box and write your own. Saving sends the complete new brief to the agent, which then checks its work against it."} />
                    <div className="row-end" style={{ justifyContent: 'flex-start', gap: 8 }}>
                      <button className="primary" disabled={busy !== null || !!briefProblem(editing.brief)} onClick={() => void act('brief', async () => { await api.messageDevTask(sel.id, '', { brief: briefToWire(editing.brief), ...(editShots.ids.length ? { attachmentIds: editShots.ids } : {}) }); editShots.clear(); setEditing(null); })}>Save and tell the agent</button>
                      <button className="ghost" onClick={() => setEditing(null)}>Cancel</button>
                    </div>
                  </div>
                )}
            </div>
          )}

          {sel.result.reasons && sel.result.reasons.length > 0 && (<><h3>Why it is not ready</h3><ul>{sel.result.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul></>)}

          {sel.result.checks && (<><h3>Checks JARVIS ran itself</h3>
            {sel.result.checks.map((c, i) => (<div key={i}><span className={`badge ${c.passed ? 'ready' : 'failed'}`}>{c.passed ? 'Passed' : c.timedOut ? 'Timed out' : `Failed (exit ${c.exitCode})`}</span> <code>{c.command}</code>{!c.passed && <pre className="tail">{c.tail}</pre>}</div>))}</>)}

          {sel.result.reviews && (<><h3>Reviews</h3>
            {sel.result.reviews.map((r) => (<div key={r.kind}><span className={`badge ${r.verdict === 'approve' ? 'ready' : 'needs_work'}`}>{r.kind === 'code' ? 'Code review' : 'Security review'}: {r.verdict === 'approve' ? 'approved' : 'changes asked'}</span> {r.summary}
              {r.issues.length > 0 && <ul>{r.issues.map((i, k) => <li key={k}><strong>{i.severity}</strong>: {i.text}</li>)}</ul>}</div>))}</>)}

          {sel.result.orientation && (sel.result.orientation.warning ? <div className="error small" role="alert">{sel.result.orientation.warning}</div> : <div className="muted small">{orientationLine(sel.result.orientation)}</div>)}
          {rtkLine(sel.result.rtk) && <div className="muted small">{rtkLine(sel.result.rtk)}</div>}
          {sel.result.diffStat && <><h3>Changes</h3><pre className="tail">{sel.result.diffStat}</pre></>}
          {!['working', 'discarded', 'cancelled'].includes(sel.status) && (
            <button className="ghost" disabled={busy !== null} onClick={() => void act('diff', async () => setDiff({ id: sel.id, ...(await api.devDiff(sel.id)) }))}>{diff?.id === sel.id ? 'Reload the full diff' : 'Show the full diff'}</button>)}
          {diff?.id === sel.id && <pre className="diff">{diff.text}{diff.truncated ? '\n… (cut off)' : ''}</pre>}

          <div className="row-end" style={{ justifyContent: 'flex-start', gap: 8, marginTop: 12 }}>
            {sel.status === 'working' && <button className="ghost" disabled={busy !== null} onClick={() => void act('cancel', () => api.cancelDevTask(sel.id))}>Cancel</button>}
            {sel.status === 'ready' && <ConfirmButton className="primary" disabled={busy !== null} ariaLabel="Open pull request" tone="primary" confirmLabel="Push and open it" message={<>This pushes the branch <b>{sel.branch}</b> to the repository's GitHub remote and opens a pull request.</>} onConfirm={() => void act('pr', () => api.openPullRequest(sel.id))}>{busy === 'pr' ? 'Opening…' : 'Open pull request'}</ConfirmButton>}
            {sel.result.pr && <a href={sel.result.pr.url} target="_blank" rel="noreferrer noopener">{sel.result.pr.url}</a>}
            {sel.status !== 'working' && sel.status !== 'discarded' && <ConfirmButton disabled={busy !== null} ariaLabel="Discard this task" confirmLabel="Discard" message="Delete this task's separate copy and branch? Anything not in a pull request is lost." onConfirm={() => void act('discard', () => api.discardDevTask(sel.id))}>Discard</ConfirmButton>}
          </div>
          {sel.status !== 'discarded' && <div className="muted small">Its separate copy is at {sel.worktreePath}. You can open it in an editor to look around.</div>}
        </section>
      )}
<section>
<h2>New coding job</h2>
      {!showNew && <button type="button" className="primary" onClick={() => setNewOpen(true)}><Icon name="plus" size={14} /> New coding job</button>}
      {showNew && <div className="dv-new">
      <div className="pb-repo"><span className="pb-title">Repository</span>
        <RepoSelect api={api} workspaceId={workspaceId} repos={repos} value={repoId} onChange={setRepoId} onAdded={(r) => setRepos((list) => [...list.filter((x) => x.id !== r.id), r])} />
      </div>
      {(() => { const r = repos.find((x) => x.id === repoId); return r ? <div className="pb-branch-line muted small">Work starts from {r.sourceBranch ? <b className="rp-mono">{r.sourceBranch}</b> : "the repository's current branch"}.</div> : null; })()}
      <input type="text" value={title} onChange={(e) => { const v = e.target.value; setBrief((cur) => (cur.goal === '' || cur.goal === title ? { ...cur, goal: v } : cur)); setTitle(v); }} placeholder="Short title" aria-label="Coding job title" maxLength={120} />
      <BriefEditor api={api} value={brief} onChange={setBrief} shots={newShots} grill={grill} onGrill={setGrill} />
      <button className="primary" disabled={busy !== null || !repoId || title.trim().length < 3 || !!briefProblem(brief)} onClick={() => void act('create', async () => {
        const t = await api.createDevTask({ repoId, title: title.trim(), brief: briefToWire(brief), checks: [], grill, ...(newShots.ids.length ? { attachmentIds: newShots.ids } : {}) });
        setOpen(t.id); setTitle(''); setBrief(EMPTY_BRIEF); newShots.clear();
      })}>{busy === 'create' ? 'Starting…' : grill ? 'Start the job and let it ask questions' : 'Start the job'}</button>
      </div>}
      </section>
      <section>
<h2>Repositories{workspaceName ? ` in ${workspaceName}` : ''}</h2>
      {repos.length === 0 && <div className="muted">No repositories in {workspaceName ?? 'this workspace'} yet. Add one once; after that you only pick it.</div>}
      <ul className="task-list">
        {repos.map((r) => (
          <li key={r.id} className="task-row">
            <span className="task-title stack"><span className="task-head">{r.name}{r.github && <span className="badge personal" title="Connected to GitHub">{r.github.owner}/{r.github.repo}</span>}{!r.workspaceId && <span className="badge" title="Added before repositories belonged to a workspace: it shows in every workspace until you keep it in one">Shared with all workspaces</span>}</span><span className="task-meta">{r.path}{r.checks.length ? ` · checks: ${r.checks.join(', ')}` : ''}</span></span>
            {!r.workspaceId && workspaceId && <button className="ghost small" disabled={busy !== null} title={`Move ${r.name} to ${workspaceName ?? 'this workspace'} only`} aria-label={`Move ${r.name} to ${workspaceName ?? 'this workspace'} only`} onClick={() => void act('mvrepo', async () => { const m = await api.setRepoWorkspace(r.id, workspaceId); setRepos((list) => list.map((x) => (x.id === m.id ? m : x))); setMoved({ id: m.id, name: m.name }); })}>Only in {workspaceName ?? 'this workspace'}</button>}
            <ConfirmButton className="ghost small" disabled={busy !== null} ariaLabel={`Remove ${r.name}`} message={<>Remove {r.name} from JARVIS? Your files on disk are not touched.</>} onConfirm={() => void act('rmrepo', async () => { await api.removeDevRepo(r.id); setRepoId((c) => (c === r.id ? '' : c)); })}>Remove</ConfirmButton>
          </li>
        ))}
      </ul>
      {moved && <div className="muted small dev-note" role="status">{moved.name} is now only in {workspaceName}. <button type="button" className="rp-link rp-switch" disabled={busy !== null} onClick={() => void act('mvrepo', async () => { const m = await api.setRepoWorkspace(moved.id, null); setRepos((list) => list.map((x) => (x.id === m.id ? m : x))); setMoved(null); })}>Undo</button></div>}
      {!addOpen && <button type="button" className="ghost" onClick={() => setAddOpen(true)}><Icon name="plus" size={14} /> Add repository</button>}
      {addOpen && !ghOpen && <RepoAddPanel add={repoAdd} inputRef={addInput} workspaceName={workspaceName} onClose={() => { repoAdd.reset(); setAddOpen(false); }} withChecks />}
      {addOpen && ghAccounts.length > 0 && <button type="button" className="rp-link rp-switch" aria-expanded={ghOpen} onClick={() => { setGhOpen(!ghOpen); setGhRepos(null); setGhPick(null); }}>{ghOpen ? 'Add by folder or link instead' : 'Pick one of your GitHub repositories instead'}</button>}
      {addOpen && ghOpen && (
        <div className="claim">
          <div className="row-end" style={{ justifyContent: 'flex-start', gap: 8, flexWrap: 'wrap' }}>
            <select value={ghAccount} onChange={(e) => { setGhAccount(e.target.value); setGhRepos(null); setGhPick(null); }} aria-label="GitHub account">{ghAccounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</select>
            <button className="ghost" disabled={busy !== null || !ghAccount} onClick={() => void act('ghlist', async () => { setGhRepos(await api.githubRepos(ghAccount, workspaceId)); })}>{busy === 'ghlist' ? 'Loading…' : ghRepos ? 'Reload my repositories' : 'Show my repositories'}</button>
          </div>
          {ghRepos && (
            <>
              <input type="text" value={ghFilter} onChange={(e) => setGhFilter(e.target.value)} placeholder="Filter by name" aria-label="Filter repositories" />
              <ul className="task-list" style={{ maxHeight: 260, overflow: 'auto' }}>
                {ghRepos.filter((r) => r.fullName.toLowerCase().includes(ghFilter.toLowerCase())).slice(0, 80).map((r) => (
                  <li key={r.fullName} className="task-row">
                    <span className="task-title stack"><span className="task-head">{r.fullName}{r.private && <span className="badge discarded">private</span>}</span>{r.description && <span className="task-meta">{r.description}</span>}</span>
                    {r.added ? <span className="muted small">added</span> : <button className="ghost small" aria-pressed={ghPick?.fullName === r.fullName} onClick={() => { setGhPick(r); setGhPath(''); }}>Choose</button>}
                  </li>
                ))}
              </ul>
            </>
          )}
          {ghPick && (
            <div>
              <strong>{ghPick.fullName}</strong>
              <div className="row-end" style={{ justifyContent: 'flex-start', gap: 12 }}>
                <label className="small"><input type="radio" name="ghmode" checked={ghMode === 'clone'} onChange={() => setGhMode('clone')} /> Clone it for me</label>
                <label className="small"><input type="radio" name="ghmode" checked={ghMode === 'link'} onChange={() => setGhMode('link')} /> I already have it</label>
              </div>
              <input type="text" value={ghPath} onChange={(e) => setGhPath(e.target.value)} placeholder={ghMode === 'clone' ? 'New folder to clone into, e.g. D:\\Coding\\' + ghPick.fullName.split('/')[1] : 'Folder of your existing clone'} aria-label="Folder" />
              <div className="muted small">{ghMode === 'clone' ? 'The folder must be new or empty. JARVIS downloads the repository there with your GitHub account.' : 'JARVIS checks that the folder is a clone of this repository before adding it.'}</div>
              <button className="primary" disabled={busy !== null || !ghPath.trim()} onClick={() => void act('ghadd', async () => { const r = await api.addGithubRepo({ accountId: ghAccount, fullName: ghPick.fullName, path: ghPath.trim(), clone: ghMode === 'clone', ...(workspaceId ? { workspaceId } : {}) }); setRepoId(r.id); setGhPick(null); setGhPath(''); setGhRepos(await api.githubRepos(ghAccount, workspaceId)); })}>{busy === 'ghadd' ? (ghMode === 'clone' ? 'Cloning…' : 'Adding…') : 'Add this repository'}</button>
            </div>
          )}
        </div>
      )}

      </section>
    </div>
  );
}
