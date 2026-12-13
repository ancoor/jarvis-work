/**
 * Tasks (Phase 5, spec Module 08): what you need to do. Tasks JARVIS finds in your work Slack and Gmail arrive as drafts,
 * sorted into blockers (someone is waiting on you), urgent (a near deadline) and the rest, grouped by day. You Approve a
 * draft (editing the title, adding details, choosing a due date and the repository it belongs to) or Reject it. An
 * approved task can be sent to the coding agents with Build, after you check the instructions they will get.
 */
import { ConfirmInline, useUndo } from '../components/ConfirmInline.tsx';
import { useEffect, useRef, useState } from 'react';
import { Api, type DevRepoEntry, type TaskItem } from '../api.ts';
import { friendlyError } from '../errors.ts';
import { groupByDay, groupByFound } from '../task-groups.ts';
import { toLocalInput as localInput } from '../task-draft.ts';
import { BriefEditor } from '../components/BriefEditor.tsx';
import { TaskRow } from '../components/TaskRow.tsx';
import { RepoSelect } from '../components/RepoSelect.tsx';
import { BranchSelect } from '../components/BranchSelect.tsx';
import { CompletedList } from '../components/CompletedList.tsx';
import { CompletionToast } from '../components/CompletionToast.tsx';
import { DraftsInbox } from '../components/DraftsInbox.tsx';
import { Icon } from '../components/Icon.tsx';
import { TaskAddBar, type NewTask } from '../components/TaskAddBar.tsx';
import { TaskDetection } from '../components/TaskDetection.tsx';
import { TaskMenu, type MenuItem } from '../components/TaskMenu.tsx';
import { useCompletion } from '../use-completion.ts';
import { useDevStages } from '../use-dev-stages.ts';
import { ScreenshotStrip, useScreenshots } from '../components/Screenshots.tsx';
import { EMPTY_BRIEF, briefFromTask, briefProblem, briefToWire, type BriefSections } from '../brief.ts';

const errText = (e: unknown): string => friendlyError(e instanceof Error ? e.message : String(e));

interface Draft { title: string; notes: string; due: string; category: '' | 'blocker' | 'urgent'; priority: 'low' | 'normal' | 'high'; repoId: string }

export function Tasks({ api, workspaceId, go }: { api: Api; workspaceId?: string; go?: (screen: 'develop') => void }) {
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [stopping, setStopping] = useState<string | null>(null);
  /** The branch work starts from is gone: the other branches to choose from. */
  const [branchFix, setBranchFix] = useState<{ repoId: string; branches: string[]; mine: string[]; defaultBranch?: string; pick: string } | null>(null);
  /** The id of the task a row's Delete is asking about. */
  const [asking, setAsking] = useState<string | null>(null);
  /** Drafts rejected a moment ago: hidden at once, rejected for good when the Undo bar goes away. */
  const [rejected, setRejected] = useState<Set<string>>(new Set());
  const rejectTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const undo = useUndo();
  const [repos, setRepos] = useState<DevRepoEntry[]>([]);
  const [building, setBuilding] = useState<string | null>(null);
  const [repoId, setRepoId] = useState('');
  const [brief, setBrief] = useState<BriefSections>(EMPTY_BRIEF);
  const [grill, setGrill] = useState(true);
  const [approving, setApproving] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const approveShots = useScreenshots(api, approving ?? undefined);
  const buildShots = useScreenshots(api, building ?? undefined);
  const comp = useCompletion(api, { onChanged: () => load(), onError: setError });
  const stages = useDevStages(api, tasks);
  // Leaving the screen with a rejection still waiting: do it now rather than lose it.
  useEffect(() => () => { for (const [id, timer] of rejectTimers.current) { clearTimeout(timer); void api.rejectTask(id).catch(() => {}); } }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const load = () => {
    api.tasks(workspaceId || undefined).then((t) => { setTasks(t); comp.clearHidden(); }).catch((e) => setError(errText(e)));
  };
  /** Names of every repository, whatever workspace it is in: a task keeps showing its repository's name. */
  const [repoNames, setRepoNames] = useState<Record<string, string>>({});
  useEffect(() => { api.devRepos().then((all) => setRepoNames(Object.fromEntries(all.map((r) => [r.id, r.name])))).catch(() => {}); }, [workspaceId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    load();
    api.devRepos(workspaceId || undefined).then((r) => { setRepos(r); setRepoId((c) => (c && r.some((x) => x.id === c) ? c : r[0]?.id || '')); }).catch(() => {});
  }, [workspaceId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errText(e));
    }
    load();
  }

  async function add(n: NewTask) {
    await run(() => api.createTask({ title: n.title, priority: n.priority, recurrence: n.recurrence, ...(workspaceId ? { workspaceId } : {}), ...(n.dueAt ? { dueAt: n.dueAt } : {}) }));
  }

  /** Reject a draft with a few seconds to change your mind: it is hidden now and rejected for good when the Undo bar goes. */
  function reject(t: TaskItem) {
    setRejected((r) => new Set(r).add(t.id));
    const unhide = () => setRejected((r) => { const n = new Set(r); n.delete(t.id); return n; });
    rejectTimers.current.set(t.id, setTimeout(() => { rejectTimers.current.delete(t.id); void run(() => api.rejectTask(t.id)).then(unhide); }, 6400));
    undo.show(`Rejected “${t.title.length > 48 ? `${t.title.slice(0, 47)}…` : t.title}”. It will not be suggested again.`, () => { clearTimeout(rejectTimers.current.get(t.id)); rejectTimers.current.delete(t.id); unhide(); });
  }

  const startApproving = (t: TaskItem) => {
    setApproving(t.id);
    setDraft({ title: t.title, notes: t.notes ?? '', due: (t.dueAt ? localInput(new Date(t.dueAt)) : ''), category: t.category ?? '', priority: t.priority, repoId: t.repoId ?? '' });
  };

  const now = new Date();
  const suggested = tasks.filter((t) => !t.confirmed && t.status === 'open' && !comp.hidden.has(t.id) && !rejected.has(t.id));
  const open = tasks.filter((t) => t.confirmed && t.status === 'open' && !comp.hidden.has(t.id));
  const done = tasks.filter((t) => t.status === 'done');

  const approvePanel = (t: TaskItem) => draft && (
    <div className="claim" role="group" aria-label={`Approve ${t.title}`} style={{ flexBasis: '100%' }} onPaste={approveShots.onPaste}>
      <div className="muted small">Make it clearer before you approve: edit the title, add details, set the date, and say which repository it belongs to.</div>
      <input type="text" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} aria-label="Title" maxLength={200} />
      <textarea value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} rows={6} aria-label="Details" placeholder="Add details: what exactly is needed, links, who to ask…" />
      <ScreenshotStrip state={approveShots} label="Screenshots for this task" />
      <div className="row-end" style={{ justifyContent: 'flex-start', gap: 8, flexWrap: 'wrap' }}>
        <label className="small">Due <input type="datetime-local" value={draft.due} onChange={(e) => setDraft({ ...draft, due: e.target.value })} /></label>
        <label className="small">Category <select value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value as Draft['category'] })} aria-label="Category">
          <option value="">Normal</option><option value="urgent">Urgent</option><option value="blocker">Blocker</option></select></label>
        <label className="small">Priority <select value={draft.priority} onChange={(e) => setDraft({ ...draft, priority: e.target.value as Draft['priority'] })} aria-label="Priority">
          <option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option></select></label>
        <div className="small rp-wrap"><span className="pb-title">Repository <span className="muted small">Pick the repository this task changes, or None.</span></span><RepoSelect api={api} workspaceId={workspaceId} repos={repos} value={draft.repoId} noneLabel="None (not code work)" onChange={(id) => setDraft((d) => (d ? { ...d, repoId: id } : d))} onAdded={addedRepo} /></div>
      </div>
      <div className="row-end" style={{ justifyContent: 'flex-start', gap: 8 }}>
        <button className="primary" disabled={!draft.title.trim()} onClick={() => void run(async () => {
          await api.updateTask(t.id, { title: draft.title.trim(), notes: draft.notes, dueAt: draft.due ? new Date(draft.due).toISOString() : null, category: draft.category || null, priority: draft.priority, repoId: draft.repoId || null });
          await api.confirmTask(t.id);
          setApproving(null); setDraft(null);
        })}>Approve</button>
        <button className="ghost" onClick={() => { setApproving(null); setDraft(null); }}>Cancel</button>
      </div>
    </div>
  );

  /** A repository was added from a form: the list gets it, and nothing else in the form changes. */
  const addedRepo = (r: DevRepoEntry) => setRepos((list) => [...list.filter((x) => x.id !== r.id), r]);

  /** Send a task to be built. If the branch it should start from is gone, offer the other branches instead of just failing. */
  async function sendBuild(t: TaskItem) {
    setError(null);
    try {
      const r = await api.buildTask(t.id, repoId, briefToWire(brief), grill);
      setBuilding(null);
      setBranchFix(null);
      setNote(`Sent to the coding agents as job #${r.number}.${grill ? ' It will ask you its questions first: answer them on the Develop screen.' : ''} Follow it under Coding jobs on the Develop screen, or ask Chat for the status of task ${r.number}.`);
    } catch (e) {
      const msg = errText(e);
      if (/source branch/i.test(msg)) {
        try {
          const info = await api.repoBranches(repoId);
          setBranchFix({ repoId, branches: info.branches, mine: info.mine ?? [], ...(info.defaultBranch ? { defaultBranch: info.defaultBranch } : {}), pick: info.defaultBranch ?? info.branches[0] ?? '' });
        } catch { /* the message below still says what is wrong */ }
      }
      setError(msg);
    }
    load();
  }

  const buildPanel = (t: TaskItem) => (
    <div className="claim" role="group" aria-label={`Build ${t.title}`}>
      <div className="muted small">The coding agents get this brief, put together as a structured prompt. Parts may quote messages written by other people, so read it and edit anything that looks wrong. Add screenshots if a picture says it better.</div>
      <div className="pb-repo"><span className="pb-title">Repository</span><RepoSelect api={api} workspaceId={workspaceId} repos={repos} value={repoId} onChange={setRepoId} onAdded={addedRepo} /></div>
      {(() => { const r = repos.find((x) => x.id === repoId); return r ? <div className="pb-branch-line muted small">Work starts from {r.sourceBranch ? <b className="rp-mono">{r.sourceBranch}</b> : "the repository's current branch"}.</div> : null; })()}
      {branchFix && branchFix.repoId === repoId && (
        <div className="pb-fix" role="group" aria-label="Choose another source branch">
          <div className="rp-error"><Icon name="alert" size={14} /> That branch is not in this repository any more. Choose the branch work should start from.</div>
          <BranchSelect branches={branchFix.branches} mine={branchFix.mine} defaultBranch={branchFix.defaultBranch} value={branchFix.pick} onChange={(b) => setBranchFix({ ...branchFix, pick: b })} />
          <button type="button" className="primary small" disabled={!branchFix.pick} onClick={() => void (async () => { try { const r = await api.setSourceBranch(branchFix.repoId, branchFix.pick); setRepos((list) => list.map((x) => (x.id === r.id ? r : x))); setBranchFix(null); await sendBuild(t); } catch (e) { setError(errText(e)); } })()}>Use this branch and build</button>
        </div>
      )}
      <BriefEditor api={api} value={brief} onChange={setBrief} shots={buildShots} grill={grill} onGrill={setGrill} />
      <div className="row-end" style={{ justifyContent: 'flex-start', gap: 8 }}>
        <button className="primary" disabled={!repoId || !!briefProblem(brief)} onClick={() => void sendBuild(t)}>{grill ? 'Send and let it ask questions' : 'Send to the coding agents'}</button>
        <button className="ghost" onClick={() => setBuilding(null)}>Cancel</button>
      </div>
    </div>
  );

  const toggle = (t: TaskItem) => void comp.complete(t);
  const startBuild = (t: TaskItem) => { setBuilding(building === t.id ? null : t.id); setBrief(briefFromTask(t)); setGrill(true); if (t.repoId) setRepoId(t.repoId); };

  /** Finish a task whose build is still going: say whether to stop the build too. */
  const stopPanel = (t: TaskItem) => {
    const dev = stages.devOf(t);
    return (
      <div className="claim" role="group" aria-label="Stop the build too?">
        <div>It is still being built. Stop the build too?</div>
        <div className="row-end" style={{ justifyContent: 'flex-start', gap: 8 }}>
          <button className="primary small" onClick={() => void (async () => { if (dev) await api.cancelDevTask(dev.id).catch(() => {}); setStopping(null); stages.refresh(); void comp.complete(t); })()}>Mark done and stop the build</button>
          <button className="ghost small" onClick={() => { setStopping(null); void comp.complete(t); }}>Mark done, keep building</button>
          <button className="ghost small" onClick={() => setStopping(null)}>Cancel</button>
        </div>
      </div>
    );
  };

  /** One primary action per row, chosen by where the task is; the rest are in the menu. */
  const rowActions = (t: TaskItem) => {
    const st = stages.stageOf(t);
    const menu: MenuItem[] = [];
    let primary: React.ReactNode = null;
    if (!t.devTaskId) {
      // Build is the main action only for code work (a task with a repository); for the rest it stays in the menu.
      if (t.repoId) primary = <button className="ghost small" onClick={() => startBuild(t)}>Build</button>;
      else menu.push({ label: 'Build with the coding agents…', icon: 'develop', onClick: () => startBuild(t) });
    } else {
      menu.push({ label: 'Open in Develop', icon: 'develop', onClick: () => go?.('develop') });
      const p = st?.primary;
      if (p === 'answer') primary = <button className="primary small" onClick={() => go?.('develop')}>Answer</button>;
      else if (p === 'review') primary = <button className="primary small" onClick={() => go?.('develop')}>Review</button>;
      else if (p === 'view_pr' && st?.prUrl) primary = <a className="button ghost small" href={st.prUrl} target="_blank" rel="noreferrer noopener">View PR <Icon name="external" size={13} /></a>;
      else if (p === 'open_develop') primary = <button className="primary small" onClick={() => go?.('develop')}>Open in Develop</button>;
      if (st && st.stage !== 'pr_open') menu.push({ label: 'Mark done anyway', icon: 'check', onClick: () => (st.stage === 'building' || st.stage === 'needs_you' ? setStopping(t.id) : void comp.complete(t)) });
      else menu.push({ label: 'Mark done', icon: 'check', onClick: () => void comp.complete(t) });
    }
    menu.push({ label: 'No longer needed', icon: 'slash', onClick: () => void comp.complete(t, 'no_longer_needed') });
    menu.push({ label: 'Delete', icon: 'alert', danger: true, onClick: () => setAsking(t.id) });
    return <>{primary}<TaskMenu label={`More for ${t.title}`} items={menu} /></>;
  };

  const row = (t: TaskItem) => (
    <TaskRow key={t.id} task={t} now={now} onToggle={toggle} leaving={comp.leaving.has(t.id)} stage={stages.stageOf(t)} repoName={(t.repoId ? repoNames[t.repoId] : undefined) ?? repos.find((r) => r.id === t.repoId)?.name} actions={rowActions(t)}>
      {building === t.id && buildPanel(t)}
      {stopping === t.id && stopPanel(t)}
      {asking === t.id && <ConfirmInline label={`Delete ${t.title}`} message="Delete this task for good? It cannot be brought back." confirmLabel="Delete" onCancel={() => setAsking(null)} onConfirm={() => { setAsking(null); void run(() => api.deleteTask(t.id)); }} />}
    </TaskRow>
  );

  return (
    <div className="tasks">
      <div className="tk-head">
        <h1>Tasks</h1>
        <TaskDetection api={api} onScanned={load} onError={setError} />
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      {note && <div className="ok small" role="status">{note}</div>}

      <TaskAddBar onAdd={add} />

      {open.length === 0 && suggested.length === 0 && <div className="muted">Nothing to do. Add a task above.</div>}
      {open.length > 0 && (
        <section>
          <h2>Your tasks ({open.length})</h2>
          {groupByDay(open, now).map((g) => (
            <div key={g.label}>
              <span className="group-label">{g.label}</span>
              <ul className="trows">{g.tasks.map(row)}</ul>
            </div>
          ))}
        </section>
      )}

      <CompletedList tasks={done} now={now} onReopen={(t) => void run(() => api.reopenTask(t.id))} onDelete={(t) => void run(() => api.deleteTask(t.id))} />
      {suggested.length > 0 && (
        <DraftsInbox
          drafts={groupByFound(suggested, now).flatMap((g) => g.tasks)} now={now} editing={approving} editor={approvePanel}
          onApprove={(t) => void run(() => api.confirmTask(t.id))} onEdit={startApproving} onAlreadyDone={(t) => void comp.complete(t)} onReject={reject}
        />
      )}

      <CompletionToast c={comp} />
      {undo.node}
    </div>
  );
}
