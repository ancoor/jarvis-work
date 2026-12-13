import { Suspense, useEffect, useRef, useState } from 'react';
import { Api, NeedsPairing, inDesktopApp } from './api.ts';
import { useBoot, type BootView } from './boot.ts';
import { Splash, type SplashView } from './components/Splash.tsx';
import { PairDevice } from './screens/PairDevice.tsx';
import { Setup } from './screens/Setup.tsx';
import { Chat } from './screens/Chat.tsx';
import { Research } from './screens/Research.tsx';
import { Develop } from './screens/Develop.tsx';
import { isHiddenInWork, resolveScreen, type NavScreen, type Screen, type Tab } from './nav.ts';
import { Sidebar } from './components/Sidebar.tsx';
import { featureScreen } from './features.ts';
import { Inbox } from './screens/Inbox.tsx';
import { Settings } from './screens/Settings.tsx';
import { popupsToShow } from './notifications-view.ts';
import { WorkspaceSwitcher } from './components/WorkspaceSwitcher.tsx';
import { useWorkspaces } from './workspace.ts';
import { Today } from './screens/Today.tsx';
import type { CalendarDayData } from './components/CalendarDay.tsx';
import { meetingsLeft } from './calendar-axis.ts';
import { dayBounds, splitDay, type CalEvent } from './calendar-layout.ts';
import type { NavBubble } from './components/Sidebar.tsx';
import { Tasks } from './screens/Tasks.tsx';
import { usePendingApprovals } from './screens/Approvals.tsx';
import { QuickAdd } from './components/QuickAdd.tsx';
import { useUndo } from './components/ConfirmInline.tsx';
import { ActiveModelChip } from './components/ActiveModelControl.tsx';
import { useActiveModel } from './use-active-model.ts';
import { PHONE, useMedia } from './use-media.ts';
import { FirstRun } from './firstrun/FirstRun.tsx';
import { needsFirstRun, realDeps as firstRunDeps } from './firstrun/deps.ts';
import { initialStep, shouldShowFlow } from './firstrun/flow.ts';
import type { FirstRunStatus } from './firstrun/types.ts';
import { realDeps as bootDeps } from './boot.ts';

/** The desktop app starts in stages (Docker, database, engine); a phone or browser just connects to the PC. */
export function App() {
  return inDesktopApp() ? <DesktopBoot /> : <RemoteBoot />;
}

/** Hold on "Ready" briefly, then fade the splash out as the app mounts. */
const READY_HOLD_MS = 250;
const FADE_MS = 200;

/** An installed copy that has not finished first-run shows the first-run flow, then the owner's Setup; everything else boots straight away. */
function DesktopBoot() {
  const [gate, setGate] = useState<FirstRunStatus | 'loading' | null>('loading');
  const [entered, setEntered] = useState<{ api: Api; needsSetup: boolean } | null>(null);
  useEffect(() => {
    let live = true;
    void needsFirstRun(firstRunDeps).then((s) => { if (live) setGate(shouldShowFlow(s, inDesktopApp()) ? s : null); });
    return () => { live = false; };
  }, []);
  if (entered) return <Entered api={entered.api} needsSetup={entered.needsSetup} />;
  if (gate === 'loading') return <Splash view={{ kind: 'boot', stage: 'checking', pct: 0, elapsedMs: 0 }} />;
  if (gate) return <FirstRun deps={firstRunDeps} bootDeps={bootDeps} initialStep={initialStep(gate)} resumed={gate.resumed} initialData={gate.data ?? null} onReady={(api, needsSetup) => setEntered({ api, needsSetup })} />;
  return <BootedDesktop />;
}

/** The connected app: the owner's Setup the first time, then the shell. */
function Entered({ api, needsSetup }: { api: Api; needsSetup: boolean }) {
  const [setupDone, setSetupDone] = useState(false);
  return needsSetup && !setupDone ? <Setup api={api} onDone={() => setSetupDone(true)} /> : <Shell api={api} />;
}

function BootedDesktop() {
  const { view, retry } = useBoot();
  const [leaving, setLeaving] = useState(false);
  const [entered, setEntered] = useState(false);
  const isReady = view.kind === 'ready';
  useEffect(() => {
    if (!isReady) return;
    const t1 = setTimeout(() => setLeaving(true), READY_HOLD_MS);
    const t2 = setTimeout(() => setEntered(true), READY_HOLD_MS + FADE_MS);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [isReady]);

  if (view.kind === 'ready' && entered) return <Entered api={view.api} needsSetup={view.needsSetup} />;
  return <Splash view={bootSplash(view)} onRetry={retry} leaving={leaving} />;
}

export function bootSplash(view: BootView): SplashView {
  if (view.kind === 'ready') return { kind: 'boot', stage: 'ready', pct: 100, elapsedMs: 0 };
  if (view.kind === 'failed') return { kind: 'boot', stage: view.stage, pct: view.pct, elapsedMs: 0, failed: { stage: view.stage, failKind: view.failKind, detail: view.detail } };
  return { kind: 'boot', stage: view.stage, pct: view.pct, elapsedMs: view.stageElapsedMs };
}

type RemotePhase = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'pair'; revoked: boolean } | { kind: 'setup' } | { kind: 'ready' };

function RemoteBoot() {
  const [api, setApi] = useState<Api | null>(null);
  const [phase, setPhase] = useState<RemotePhase>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const a = await Api.connect();
        if (cancelled) return;
        setApi(a);
        const h = await a.health();
        setPhase(h.setup ? { kind: 'ready' } : { kind: 'setup' });
      } catch (e) {
        if (cancelled) return;
        if (e instanceof NeedsPairing) setPhase({ kind: 'pair', revoked: e.reason === 'revoked' });
        else setPhase({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [attempt]);
  const again = () => { setPhase({ kind: 'loading' }); setAttempt((n) => n + 1); };

  if (phase.kind === 'pair') return <PairDevice revoked={phase.revoked} onPaired={again} />;
  if (phase.kind === 'error') return <Splash view={{ kind: 'connect', failed: phase.message }} onRetry={again} />;
  if (phase.kind === 'loading' || !api) return <Splash view={{ kind: 'connect' }} />;
  if (phase.kind === 'setup') return <Setup api={api} onDone={() => setPhase({ kind: 'ready' })} />;
  return <Shell api={api} />;
}

/** How many confirmed tasks are overdue or due within a day; refreshed every minute for the sidebar badge. */
interface TaskSummary { open: number; drafts: number; due: number }

/** What is waiting in each workspace: tasks due, approved tasks, and drafts that need a decision. */
function useTaskCounts(api: Api, everyMs = 60_000): { due: Record<string, number>; summary: Record<string, TaskSummary>; refresh: () => void } {
  const [state, setState] = useState<{ due: Record<string, number>; summary: Record<string, TaskSummary> }>({ due: {}, summary: {} });
  const load = useRef(() => {});
  load.current = () => { api.dueCounts().then((r) => setState({ due: r.counts, summary: r.summary ?? {} })).catch(() => {}); };
  useEffect(() => {
    load.current();
    const t = setInterval(() => load.current(), everyMs);
    return () => clearInterval(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...state, refresh: () => load.current() };
}

/** How many meetings are on now or still to come today in this workspace, for the bubble on Today. Undefined until known, and with no calendar. */
function useMeetingsLeft(api: Api, workspaceId: string, everyMs = 5 * 60_000): number | undefined {
  const [events, setEvents] = useState<CalEvent[] | null>(null);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!workspaceId) return;
    let live = true;
    setEvents(null);
    const load = () => {
      const { from, to } = dayBounds(new Date());
      api.calendarDay(from, to, workspaceId).then((d) => {
        if (!live) return;
        const data = d as CalendarDayData;
        setEvents(data.connected ? data.accounts.flatMap((a) => a.events.map((e) => ({ ...e, accountId: a.id, accountLabel: a.label }))) : null);
      }).catch(() => {});
    };
    load();
    const poll = setInterval(load, everyMs);
    const tick = setInterval(() => setNow(new Date()), 60_000);
    return () => { live = false; clearInterval(poll); clearInterval(tick); };
  }, [workspaceId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!events) return undefined;
  const { from, to } = dayBounds(now);
  return meetingsLeft(splitDay(events, from, to).timed, now);
}

/** Polls notifications for the sidebar badge and shows desktop pop-ups for new ones (while the app is open). */
function useNotifications(api: Api, workspaceId: string, go: (s: Screen) => void, everyMs = 30_000): { unread: number; refresh: () => void } {
  const [unread, setUnread] = useState(0);
  const seen = useRef(new Set<string>());
  const first = useRef(true);
  const load = () => {
    if (!workspaceId) return;
    api.notifications(workspaceId).then((r) => {
      setUnread(r.unread);
      const pops = popupsToShow(r.items, seen.current, first.current);
      first.current = false;
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        for (const n of pops) { try { const x = new Notification(n.title, { ...(n.body ? { body: n.body } : {}) }); x.onclick = () => { window.focus(); if (n.screen) go(n.screen as Screen); }; } catch { /* the pop-up is a nicety */ } }
      }
    }).catch(() => {});
  };
  // Switching workspace counts that workspace's updates at once; what was already shown elsewhere does not pop up again as new.
  useEffect(() => {
    setUnread(0);
    seen.current = new Set();
    first.current = true;
    load();
    const t = setInterval(load, everyMs);
    return () => clearInterval(t);
  }, [workspaceId]); // eslint-disable-line react-hooks/exhaustive-deps
  return { unread, refresh: load };
}

/** What in Settings needs a look: accounts that are off or signed out, and a backup that is missing or old. Refreshed every five minutes. */
const OLD_BACKUP_DAYS = 3;
function useSettingsAttention(api: Api, everyMs = 5 * 60_000): Partial<Record<Tab, string>> {
  const [out, setOut] = useState<Partial<Record<Tab, string>>>({});
  useEffect(() => {
    let live = true;
    const load = async () => {
      const next: Partial<Record<Tab, string>> = {};
      try {
        const accounts = await api.integrationAccounts();
        const bad = accounts.filter((a) => a.enabled && a.status !== 'connected').length;
        if (bad > 0) next.connections = bad === 1 ? '1 account needs sign-in' : `${bad} accounts need sign-in`;
      } catch { /* a quiet failure is not worth a dot */ }
      try {
        const b = await api.backupStatus();
        const last = b.backups.map((x) => Date.parse(x.at)).filter(Number.isFinite).sort((x, y) => y - x)[0];
        if (b.settings.lastError) next.backup = 'The last backup failed';
        else if (last === undefined) next.backup = 'No backup yet';
        else if (Date.now() - last > OLD_BACKUP_DAYS * 86_400_000) next.backup = `Last backup is more than ${OLD_BACKUP_DAYS} days old`;
      } catch { /* same */ }
      if (live) setOut(next);
    };
    void load();
    const t = setInterval(() => void load(), everyMs);
    return () => { live = false; clearInterval(t); };
  }, [api, everyMs]);
  return out;
}

function Shell({ api }: { api: Api }) {
  const [place, setPlace] = useState<{ screen: NavScreen; tab?: Tab | undefined }>({ screen: 'chat' });
  const screen = place.screen;
  /** Old ids (from notifications and links) are understood and sent to their new home. */
  const setScreen = (id: Screen | string) => setPlace(resolveScreen(id));
  const attention = useSettingsAttention(api);
  const [quickOpen, setQuickOpen] = useState(false);
  /** Bumped after a task is added from anywhere, so Today and Tasks show it at once. */
  const [tasksVersion, setTasksVersion] = useState(0);
  const undo = useUndo();
  const ws = useWorkspaces(api);
  const wsId = ws.activeId;
  const approvals = usePendingApprovals(api, wsId);
  /** Connections > GitHub > Add repository goes to Develop and opens the one add panel there. */
  const [addRepoIntent, setAddRepoIntent] = useState(false);
  const taskCounts = useTaskCounts(api);
  const dueCounts = taskCounts.due;
  const elsewhere = ws.list.filter((w) => w.id !== wsId && (dueCounts[w.id] ?? 0) > 0).map((w) => ({ id: w.id, name: w.name, count: dueCounts[w.id] ?? 0 }));
  const meetings = useMeetingsLeft(api, wsId);
  const mine = taskCounts.summary[wsId];
  const notices = useNotifications(api, wsId, setScreen);
  // Bubbles on the navigation: today's meetings still to come and approved tasks on Today; drafts waiting for a decision on Tasks.
  const bubbles: Partial<Record<Screen, NavBubble[]>> = {
    today: [
      ...(meetings ? [{ icon: 'today' as const, count: meetings, tone: 'cyan' as const, label: `${meetings} meeting${meetings === 1 ? '' : 's'} on now or still to come today` }] : []),
    ],
    inbox: approvals.items.length === 0 && notices.unread > 0 ? [{ icon: 'notifications' as const, count: notices.unread, tone: 'plain' as const, label: `${notices.unread} unread update${notices.unread === 1 ? '' : 's'}` }] : [],
    tasks: mine && mine.drafts > 0 ? [{ icon: 'tasks' as const, count: mine.drafts, tone: 'amber' as const, label: `${mine.drafts} draft${mine.drafts === 1 ? '' : 's'} waiting for your decision` }] : [],
  };
  const [openSwitcher, setOpenSwitcher] = useState(0);
  // The one active model: a chip on every screen (in the header on a phone), the same control inline in Settings > Models.
  const active = useActiveModel(api, wsId);
  const [openModel, setOpenModel] = useState(0);
  const phone = useMedia(PHONE);
  const modelChip = <ActiveModelChip store={active} openSignal={openModel} />;

  // A Work (company) workspace is for work: the screens a feature marks `hideInWork` are hidden there.
  const isWork = ws.isWork;
  /** The screen a feature supplies for this place, if it is one. */
  const FeatureView = featureScreen(screen);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && e.key === ',') { e.preventDefault(); setScreen('settings'); return; }
      if (e.ctrlKey && e.altKey && !e.shiftKey && e.key.toLowerCase() === 'n') { e.preventDefault(); setQuickOpen(true); return; }
      if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === 'm') { e.preventDefault(); setOpenModel((n) => n + 1); return; }
      if (e.ctrlKey && e.altKey && !e.shiftKey && e.key.toLowerCase() === 'w') { e.preventDefault(); setOpenSwitcher((n) => n + 1); return; }
      if (e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && /^[1-9]$/.test(e.key)) {
        const target = ws.list[Number(e.key) - 1];
        if (target) { e.preventDefault(); ws.select(target.id); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ws.list, ws.select]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (isWork && isHiddenInWork(screen)) setPlace({ screen: 'chat' });
  }, [isWork, screen]);

  return (
    <div className="app">
      <a className="skip-link" href="#main">Skip to content</a>
      <Sidebar switcher={<WorkspaceSwitcher list={ws.list} activeId={wsId} due={dueCounts} onSelect={ws.select} onCreate={ws.create} openSignal={openSwitcher} />} screen={screen} onGo={setScreen} isWork={isWork} bubbles={bubbles} counts={{ inbox: approvals.items.length }} onQuickAdd={() => setQuickOpen(true)} modelChip={modelChip} dots={Object.keys(attention).length > 0 ? { settings: `Settings, ${Object.values(attention).join(', ')}` } : {}} />
      <div className="main-col">
      {!phone && <div className="app-topbar">{modelChip}</div>}
      <main className="content" id="main" tabIndex={-1}>
        {/* Chat stays mounted (just hidden) so the voice session and its hotkey
            survive switching screens, instead of reloading the voice models. */}
        <div className="screen" hidden={screen !== 'chat'}><Chat api={api} workspaceId={wsId} active={active} onOpenModel={() => setOpenModel((n) => n + 1)} /></div>
        {screen === 'today' && ws.ready && <Today key={`today-${tasksVersion}`} api={api} go={setScreen} onQuickAdd={() => setQuickOpen(true)} isWork={isWork} workspaceId={wsId} elsewhere={elsewhere} onSwitch={ws.select} onTasksChanged={taskCounts.refresh} />}
        {screen === 'tasks' && ws.ready && <Tasks key={`tasks-${tasksVersion}`} api={api} workspaceId={wsId} go={setScreen} />}
        {screen === 'research' && <Research api={api} />}
        {FeatureView && <Suspense fallback={null}><FeatureView api={api} tab={place.tab} onTab={(t) => setPlace({ screen, tab: t })} go={setScreen} /></Suspense>}
        {screen === 'develop' && ws.ready && <Develop api={api} workspaceId={wsId} workspaceName={ws.list.find((w) => w.id === wsId)?.name} startWithAdd={addRepoIntent} onStartHandled={() => setAddRepoIntent(false)} />}
        {screen === 'inbox' && <Inbox api={api} workspaceId={wsId} approvals={approvals.items} refreshApprovals={approvals.refresh} go={setScreen as (s: never) => void} refreshNotices={notices.refresh} />}
        {screen === 'settings' && ws.ready && <Settings api={api} active={active} tab={place.tab} onTab={(t) => setPlace({ screen: 'settings', tab: t })} workspaceId={wsId} workspaceName={ws.list.find((w) => w.id === wsId)?.name} attention={attention} onOpenRepositories={() => setScreen('develop')} onAddRepository={() => { setAddRepoIntent(true); setScreen('develop'); }} />}
      </main>
      </div>
      {quickOpen && (
        <QuickAdd
          workspaceName={ws.list.find((w) => w.id === wsId)?.name}
          onClose={() => setQuickOpen(false)}
          onAdd={async (input) => {
            const t = await api.createTask({ title: input.title, priority: input.priority, ...(input.dueAt ? { dueAt: input.dueAt } : {}), ...(wsId ? { workspaceId: wsId } : {}) });
            taskCounts.refresh();
            setTasksVersion((n) => n + 1);
            undo.show(`Added "${input.title}"`, async () => { await api.deleteTask(t.id).catch(() => {}); taskCounts.refresh(); setTasksVersion((n) => n + 1); });
          }}
        />
      )}
      {undo.node}
    </div>
  );
}
