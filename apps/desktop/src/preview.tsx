/**
 * Design preview: renders any screen (or pop-up) with sample data so the look can be reviewed without the app's backend.
 *   http://localhost:5173/preview.html?screen=tasks
 *   http://localhost:5173/preview.html?screen=connections&modal=slack
 * Never part of the shipped app: the production build only includes index.html.
 */
import { StrictMode, Suspense, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './tokens.css';
import './styles.css';
import './design.css';
import './today.css';
import './complete.css';
import './tasks.css';
import './remote.css';
import './active-model.css';
import './chat-continuity.css';
import './progress.css';
import './pocket.css';
import './firstrun.css';
import { Api } from './api.ts';
import { ActiveModelChip } from './components/ActiveModelControl.tsx';
import { useActiveModel, type ActiveModelStore } from './use-active-model.ts';
import { PHONE, useMedia } from './use-media.ts';
import { Sidebar } from './components/Sidebar.tsx';
import { QuickAdd } from './components/QuickAdd.tsx';
import { WorkspaceSwitcher } from './components/WorkspaceSwitcher.tsx';
import { resolveScreen, type NavScreen, type Screen, type Tab } from './nav.ts';
import { previewApi } from './preview-fixtures.ts';
import { loadFeatures, previewExtras, previewPlace, previewScreen } from './features.ts';
import { Inbox } from './screens/Inbox.tsx';
import { Chat } from './screens/Chat.tsx';
import { AddAccount, GithubSetup, GoogleSetup, SlackSetup } from './screens/Connections.tsx';
import { Settings } from './screens/Settings.tsx';
import { Develop } from './screens/Develop.tsx';
import { AddConnection } from './screens/Providers.tsx';
import { Research } from './screens/Research.tsx';
import { Tasks } from './screens/Tasks.tsx';
import { Today } from './screens/Today.tsx';
import { SplashPreview } from './preview-splash.tsx';
import { VoicePreview } from './preview-voice.tsx';
import { FirstRunPreview } from './firstrun/preview.tsx';

await loadFeatures();
let api = previewApi(await previewExtras()) as unknown as Api;
const q = new URLSearchParams(location.search);
// DEV ONLY QA path: ?live=<api port>#token=<bearer> drives the REAL API through the real Api class (the Tauri shell's api_info is faked here). The token stays in the URL fragment, never in the repo.
const live = q.get('live');
if (live) {
  const token = new URLSearchParams(location.hash.slice(1)).get('token') ?? '';
  (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = { invoke: async () => ({ port: Number(live), token }) };
  api = await Api.connect();
}
// A feature can open the preview on its own places (see its preview.place); otherwise ?screen= is a navigation id.
const initial: { screen: NavScreen; tab?: Tab | undefined } = previewPlace(q) ?? resolveScreen(q.get('screen') ?? 'tasks');
const modal = q.get('modal');
const work = q.get('work') !== '0';

const noop = async () => {};

/** Sample counts for looking at the navigation bubbles: ordinary, big numbers, one bubble only, and none. */
function bubblesFor(kind: string | null): Record<string, { icon: 'today' | 'tasks'; count: number; tone: 'cyan' | 'plain' | 'amber'; label: string }[]> {
  const m = (n: number) => ({ icon: 'today' as const, count: n, tone: 'cyan' as const, label: n + ' meetings on now or still to come today' });
  const t = (n: number) => ({ icon: 'tasks' as const, count: n, tone: 'plain' as const, label: n + ' approved tasks open' });
  const d = (n: number) => ({ icon: 'tasks' as const, count: n, tone: 'amber' as const, label: n + ' drafts waiting for your decision' });
  void t;
  if (kind === 'big') return { today: [m(120)], tasks: [d(9)] };
  if (kind === 'one') return { today: [m(2)], tasks: [] };
  if (kind === 'none') return {};
  return { today: [m(3)], tasks: [d(6)] };
}
const apps = [{ id: 'gmail', name: 'Gmail', auth: 'google_oauth', blurb: 'Read and search email.' }, { id: 'slack', name: 'Slack', auth: 'slack_oauth', blurb: 'Read channels.' }];
const workspaces = [{ id: 'w1', name: 'Personal', type: 'personal' }, { id: 'w2', name: 'Work', type: 'company' }];
const catalog = [{ providerId: 'anthropic', displayName: 'Anthropic (API)', adapter: 'anthropic', sameProviderAccountFallback: 'prohibited' as const }, { providerId: 'llamacpp', displayName: 'Local model (llama.cpp)', adapter: 'openai_compat', sameProviderAccountFallback: 'allowed' as const }];

function Screens({ screen, tab, go, setTab, active, openModel }: { screen: NavScreen; tab: Tab | undefined; go: (s: Screen) => void; setTab: (t: Tab | undefined) => void; active: ActiveModelStore; openModel: () => void }) {
  const [intent, setIntent] = useState(false);
  switch (screen) {
    case 'chat': return <Chat api={api} workspaceId={work ? 'w2' : 'w1'} active={active} onOpenModel={openModel} />;
    case 'today': return <Today api={api} go={go as never} isWork={work} elsewhere={work ? [{ id: 'w1', name: 'Personal', count: 2 }] : [{ id: 'w2', name: 'Work', count: 3 }]} onSwitch={noop} />;
    case 'tasks': return <Tasks api={api} workspaceId="" />;
    case 'develop': return <Develop api={api} workspaceId={work ? 'w2' : 'w1'} workspaceName={work ? 'Work' : 'Personal'} startWithAdd={intent} onStartHandled={() => setIntent(false)} />;
    case 'research': return <Research api={api} />;
    case 'inbox': return <Inbox api={api} workspaceId={work ? 'w2' : 'w1'} approvals={q.get('approvals') === '0' ? [] : [{ id: 'ap1', prompt: { action: 'Post to Slack', account: 'Rikoouu Slack', targets: ['#eng'], dataPreview: 'Deploy is done, thanks everyone!', untrustedSources: ['Gmail: Release approval'] } }]} refreshApprovals={() => {}} go={go as never} refreshNotices={() => {}} />;
    case 'settings': return <Settings api={api} active={active} tab={tab} onTab={setTab} workspaceId={work ? 'w2' : 'w1'} workspaceName={work ? 'Work' : 'Personal'} attention={q.get('attention') === '1' ? { connections: '1 account needs sign-in', backup: 'No backup yet' } : {}} onOpenRepositories={() => go('develop')} onAddRepository={() => { setIntent(true); go('develop'); }} />;
    default: {
      const FeatureView = previewScreen(screen);
      if (FeatureView) return <Suspense fallback={null}><FeatureView api={api} tab={tab} onTab={(t) => setTab(t)} go={noop} query={q} /></Suspense>;
      return <div className="tasks"><h1>{screen}</h1><p className="muted">No preview for this screen.</p></div>;
    }
  }
}

let clicked = false;

function Preview() {
  const [place, setPlace] = useState<{ screen: NavScreen; tab?: Tab | undefined }>(initial);
  const [quick, setQuick] = useState(modal === 'quickadd');
  const screen = place.screen;
  const setScreen = (id: Screen | string) => setPlace(resolveScreen(id));
  const active = useActiveModel(api, work ? 'w2' : 'w1');
  const [openModel, setOpenModel] = useState(q.get('amopen') ? 1 : 0);
  const phone = useMedia(PHONE);
  const modelChip = <ActiveModelChip store={active} openSignal={openModel} />;
  // The same shortcut as the app: Ctrl+, opens Settings.
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (e.ctrlKey && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'm') { e.preventDefault(); setOpenModel((n) => n + 1); } if (e.ctrlKey && !e.altKey && !e.shiftKey && e.key === ',') { e.preventDefault(); setScreen('settings'); } if (e.ctrlKey && e.altKey && !e.shiftKey && e.key.toLowerCase() === 'n') { e.preventDefault(); setQuick(true); } };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);
  // ?click=Approve|Show message  clicks those buttons in order, so states that need a click can be reviewed.
  useEffect(() => {
    if (clicked) return; // React runs effects twice in development; click only once
    clicked = true;
    const steps = (q.get('click') ?? '').split('|').filter(Boolean);
    steps.forEach((label, i) => setTimeout(() => {
      const el = label.startsWith('css:') ? document.querySelector<HTMLElement>(label.slice(4)) : Array.from(document.querySelectorAll<HTMLElement>('button, summary, a')).find((b) => (b.textContent ?? '').trim().startsWith(label));
      el?.click();
    }, 1800 + i * 800));
  }, []);
  return (
    <div className="app">
      <Sidebar onQuickAdd={() => setQuick(true)} switcher={<WorkspaceSwitcher list={workspaces} activeId={work ? 'w2' : 'w1'} onSelect={noop} onCreate={async () => {}} due={{ w1: 2, w2: 3 }} />} screen={screen} onGo={setScreen} isWork={work} bubbles={bubblesFor(q.get('bub'))} counts={{ inbox: q.get('approvals') === '0' ? 0 : 1 }} modelChip={modelChip} dots={q.get('attention') === '1' ? { settings: 'Settings, 1 account needs sign-in' } : {}} />
      <div className="main-col">
      {!phone && <div className="app-topbar">{modelChip}</div>}
      <main className="content" id="main">
        <div className="screen" hidden={screen !== 'chat'}>{screen === 'chat' && <Chat api={api} workspaceId={work ? 'w2' : 'w1'} active={active} onOpenModel={() => setOpenModel((n) => n + 1)} />}</div>
        {screen !== 'chat' && <Screens screen={screen} tab={place.tab} go={setScreen} setTab={(t) => setPlace({ screen, tab: t })} active={active} openModel={() => setOpenModel((n) => n + 1)} />}
      </main>
      </div>
      {quick && <QuickAdd workspaceName={work ? 'Work' : 'Personal'} onClose={() => setQuick(false)} onAdd={async () => {}} />}
      {modal === 'google' && <GoogleSetup current="300188527834-p7m3ss.apps.googleusercontent.com" onClose={noop} onSave={noop} />}
      {modal === 'slack' && <SlackSetup current={undefined} onClose={noop} onSave={noop} />}
      {modal === 'github' && <GithubSetup current={undefined} onClose={noop} onSave={noop} />}
      {modal === 'addaccount' && <AddAccount app={apps[0]!} workspaces={workspaces} onClose={noop} onAdd={noop} />}
      {modal === 'addconnection' && <AddConnection api={api} catalog={catalog} onClose={noop} onAdded={noop} />}
    </div>
  );
}

// ?screen=splash&stage=docker|database|engine|slow|failed-docker|failed-engine|ready|run|connect|connect-failed  shows the startup screen on the real useBoot hook with a fake shell.
const splashStage = q.get('screen') === 'splash' ? (q.get('stage') ?? 'docker') : null;
// ?screen=voice&vp=<state>  shows the voice panel on its own (see preview-voice.tsx).
const voiceScreen = q.get('screen') === 'voice';
// ?screen=firstrun&step=welcome|check|docker-consent|...|db|ready|fail-<kind>  shows the first-run flow on its real components with a fake shell (see firstrun/preview.tsx).
const firstRunStep = q.get('screen') === 'firstrun' ? (q.get('step') ?? 'welcome') : null;
createRoot(document.getElementById('root')!).render(<StrictMode>{firstRunStep ? <FirstRunPreview step={firstRunStep} /> : splashStage ? <SplashPreview stage={splashStage} /> : voiceScreen ? <VoicePreview /> : <Preview />}</StrictMode>);

// Screenshots are taken at an arbitrary instant, so the preview holds still instead of fading and sliding in.
const still = document.createElement('style');
// The startup screen is checked for its own motion, so it is left alone.
still.textContent = '*, *::before, *::after { animation: none !important; transition: none !important; }';
if (!splashStage && (!firstRunStep || q.get('still') === '1') && (!voiceScreen || q.get('still') === '1')) document.head.appendChild(still);

// ?tick=1 finishes the first row, ?tick=how also opens "How?", so the moment can be captured.
if (q.get('tick')) {
  setTimeout(() => {
    (document.querySelector('.tk-check') as HTMLElement | null)?.click();
    if (q.get('tick') === 'how') setTimeout(() => (Array.from(document.querySelectorAll('.tk-toast-btn.quiet'))[0] as HTMLElement | undefined)?.click(), 700);
  }, 600);
}
