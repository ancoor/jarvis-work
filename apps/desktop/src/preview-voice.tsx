/**
 * Voice panel preview: ?screen=voice&vp=<state>. Only used by the preview, never by the app. It draws the real VoiceSetup with the real
 * PocketSetup, but the sidecar is a scripted fake: nothing is installed, downloaded or spoken. Add &still=1 to freeze all motion for a screenshot.
 *
 *   not-installed-low-ram  active-change-voice
 *   s0-current (the panel before the Speaking voice section)   not-installed  cannot-install  installing-estimate  installing-unknown  install-error
 *   choose-model-roomy  choose-model-low-ram  downloading-0  downloading-42  download-offline-error  download-cancelled-resume  verifying
 *   ready-pick-voice  voice-preparing-sample  voice-playing  ready-chosen  pending-switch  active  fallback-notice  remove-confirm  removed-freed
 *
 * &open=0 starts with the cards closed. window.__vp lets a test drive it: sent (the messages the panel would send), setPercent(n), setStatus(patch), setTts(patch), sample(msg).
 */
import { useEffect, useMemo, useState } from 'react';
import { PocketSetup } from './screens/PocketSetup.tsx';
import { VoiceSetup } from './screens/VoiceSetup.tsx';
import { BLOCKER_FALLBACK, VOICES, type PocketUi } from './pocket-setup.ts';
import type { PocketClient, PocketStatus, PocketTask, TtsProfile, TtsSampleMessage } from './pocket-status.ts';
import type { SetupView } from './voice-setup.ts';

const MB = 1_000_000;
const task = (t: Partial<PocketTask> & { kind: string }): PocketTask => ({ phase: '', status: 'running', cancellable: true, freedBytes: null, doneBytes: 0, totalBytes: 0, percent: null, estimated: false, etaS: null, elapsedS: 0, ...t });
const status = (over: Partial<PocketStatus> = {}): PocketStatus => ({
  state: 'not_installed', installed: false, canInstall: true, downloadedModel: null, model: 'english', voice: 'eve',
  models: [{ id: 'english', ramMb: 1100, diskMb: 219 }, { id: 'english_7m_2026-10', ramMb: 600, diskMb: 66 }, { id: 'english_2m_2026-10', ramMb: 500, diskMb: 47 }],
  voices: VOICES.map((id) => ({ id })), memory: { availableMb: 8000, totalMb: 16000 }, task: null, diskUsedMb: 0, partialBytes: 0, ...over,
});
const piper: TtsProfile = { engine: 'piper', active: 'piper', model: 'english', voice: 'eve' };
const ready = (over: Partial<PocketStatus> = {}) => status({ state: 'ready', installed: true, downloadedModel: 'english', diskUsedMb: 1300, ...over });
const pocketUi: Partial<PocketUi> = { selected: 'pocket' };
const dl = (over: Partial<PocketTask>) => task({ kind: 'download', phase: 'downloading', totalBytes: 219 * MB, ...over });

interface Fixture { status: PocketStatus | null; tts?: TtsProfile; sample?: TtsSampleMessage; ui?: Partial<PocketUi> }
const FIXTURES: Record<string, Fixture> = {
  's0-current': { status: null },
  'not-installed': { status: status(), ui: pocketUi },
  'not-installed-low-ram': { status: status({ memory: { availableMb: 2300, totalMb: 8000 } }), ui: pocketUi },
  'cannot-install': { status: status({ canInstall: false, installBlocker: BLOCKER_FALLBACK }), ui: pocketUi },
  'installing-estimate': { status: status({ state: 'installing', task: task({ kind: 'install', phase: 'downloading', percent: 41, estimated: true, elapsedS: 20 }) }), ui: pocketUi },
  'installing-unknown': { status: status({ state: 'installing', task: task({ kind: 'install', phase: 'resolving', elapsedS: 12 }) }), ui: pocketUi },
  'install-error': { status: status({ task: task({ kind: 'install', phase: 'installing', status: 'error', percent: 30, estimated: true, elapsedS: 9, error: "The add-on could not be installed because 'uv' was not found. Install uv, then try again." }) }), ui: pocketUi },
  'choose-model-roomy': { status: status({ state: 'installed_no_model', installed: true, task: task({ kind: 'install', status: 'done', percent: 100, estimated: true }) }), ui: pocketUi },
  'choose-model-low-ram': { status: status({ state: 'installed_no_model', installed: true, memory: { availableMb: 2300, totalMb: 8000 } }), ui: pocketUi },
  'downloading-0': { status: status({ state: 'downloading', installed: true, task: dl({ percent: 0 }) }), ui: pocketUi },
  'downloading-42': { status: status({ state: 'downloading', installed: true, task: dl({ percent: 42, doneBytes: 92 * MB, etaS: 41, elapsedS: 30 }) }), ui: pocketUi },
  'download-offline-error': { status: status({ state: 'installed_no_model', installed: true, partialBytes: 92 * MB, task: dl({ status: 'error', percent: 42, doneBytes: 92 * MB, error: "Can't reach the download site. Check your internet and try again. What's already downloaded is kept." }) }), ui: pocketUi },
  'download-cancelled-resume': { status: status({ state: 'installed_no_model', installed: true, partialBytes: 92 * MB, task: dl({ status: 'cancelled', percent: 42, doneBytes: 92 * MB }) }), ui: pocketUi },
  'verifying': { status: status({ state: 'downloading', installed: true, task: dl({ phase: 'verifying', cancellable: false, doneBytes: 219 * MB, percent: null, estimated: true, elapsedS: 2 }) }), ui: pocketUi },
  'ready-pick-voice': { status: ready({ voice: '' }), tts: { ...piper, voice: '' }, ui: pocketUi },
  'voice-preparing-sample': { status: ready(), sample: { status: 'preparing', voice: 'anna' }, ui: pocketUi },
  'voice-playing': { status: ready(), sample: { status: 'playing', voice: 'george' }, ui: pocketUi },
  'ready-chosen': { status: ready(), ui: pocketUi },
  'pending-switch': { status: ready(), tts: { engine: 'pocket', active: 'piper', pending: 'pocket', model: 'english', voice: 'eve' } },
  'active': { status: ready({ state: 'active' }), tts: { engine: 'pocket', active: 'pocket', model: 'english', voice: 'eve' } },
  'fallback-notice': { status: ready(), tts: { engine: 'pocket', active: 'piper', model: 'english', voice: 'eve', fallback: { reason: 'The voice engine stopped while speaking (out of memory). Details: MemoryError in the speech model.' } } },
  'active-change-voice': { status: ready({ state: 'active' }), tts: { engine: 'pocket', active: 'pocket', model: 'english', voice: 'eve' }, ui: { changeVoice: true } },
  'remove-confirm': { status: ready(), ui: { ...pocketUi, confirmRemove: true } },
  'removed-freed': { status: status({ task: task({ kind: 'remove', phase: 'removing', status: 'done', freedBytes: 1300 * MB }) }) },
};

type Sent = Record<string, unknown>;
interface Bridge { sent: Sent[]; setPercent(n: number): void; setStatus(patch: Partial<PocketStatus>): void; setTts(patch: Partial<TtsProfile>): void; sample(m: TtsSampleMessage): void }

// One scripted sidecar per page load (React may run the setup twice in development).
let cache: { name: string; client: PocketClient | null; sent: Sent[]; bridge: Omit<Bridge, 'setTts' | 'sample'> } | null = null;

export function VoicePreview() {
  const name = new URLSearchParams(location.search).get('vp') ?? 's0-current';
  const q = new URLSearchParams(location.search);
  const base = FIXTURES[name] ?? FIXTURES['s0-current']!;
  // &open=0 leaves the engine cards closed (nothing chosen yet), so opening one can be tested.
  const fx = q.get('open') === '0' ? { ...base, ui: { ...base.ui, selected: null } } : base;
  const [view] = useState<SetupView>({ phase: 'idle' });
  const [tts, setTts] = useState<TtsProfile>(fx.tts ?? piper);
  const [sample, setSample] = useState<TtsSampleMessage | null>(fx.sample ?? null);
  const { client, sent } = useMemo(() => {
    if (cache && cache.name === name) return { client: cache.client, sent: cache.sent };
    let st: PocketStatus | null = fx.status ? structuredClone(fx.status) : null;
    const sent: Sent[] = [];
    const subs = new Set<() => void>();
    const push = () => subs.forEach((f) => f());
    const set = (patch: Partial<PocketStatus>) => { if (st) st = { ...st, ...patch }; push(); };
    const mock: PocketClient = {
      status: async () => (st ? structuredClone(st) : null),
      install: async () => { sent.push({ call: 'install' }); set({ state: 'installing', task: task({ kind: 'install', phase: 'resolving', percent: 10, estimated: true, elapsedS: 1 }) }); },
      download: async (model, voice) => { sent.push({ call: 'download', model, voice }); set({ state: 'downloading', task: dl({ percent: 0 }) }); },
      cancel: async () => { sent.push({ call: 'cancel' }); const t = st?.task; if (t) set({ state: t.kind === 'install' ? 'not_installed' : 'installed_no_model', partialBytes: t.doneBytes, task: { ...t, status: 'cancelled' } }); },
      remove: async () => { sent.push({ call: 'remove' }); const freed = st?.diskUsedMb ?? 0; set({ state: 'not_installed', installed: false, downloadedModel: null, diskUsedMb: 0, task: task({ kind: 'remove', status: 'done', freedBytes: freed * MB }) }); return { freedMb: freed }; },
      subscribe: (cb) => { subs.add(cb); return () => subs.delete(cb); },
    };
    const bridge: Omit<Bridge, 'setTts' | 'sample'> = {
      sent,
      setPercent: (n) => { const t = st?.task; if (t) set({ task: { ...t, percent: n, doneBytes: Math.round((t.totalBytes || 0) * n / 100) } }); },
      setStatus: set,
    };
    const made = { client: st || name !== 's0-current' ? mock : null, sent };
    cache = { name, ...made, bridge };
    return made;
  }, [name]);
  useEffect(() => {
    if (!cache) return;
    (window as unknown as { __vp: Bridge }).__vp = { ...cache.bridge, setTts: (p) => setTts((x) => ({ ...x, ...p })), sample: (m) => setSample({ ...m }) };
  });
  const record = (m: Sent) => sent.push(m);

  return (
    <div style={{ height: '100vh' }}><main className="content"><div className="chat">
      <header className="chat-head"><button className="ghost">New chat</button><div className="spacer" /><button className="ghost" aria-expanded="true">Voice</button></header>
      <VoiceSetup
        profile={{ wake_word: true, interrupt: true, enrolled: true, available: true, tts }}
        view={view} onToggleWake={() => {}} onToggleInterrupt={() => {}} onStart={() => {}} onCancel={() => {}} onClose={() => {}}
        speaking={client && (
          <PocketSetup client={client} tts={tts} sampleMessage={sample} initialUi={fx.ui}
            onSetTts={(engine, model, voice) => { record({ type: 'set_tts', engine, ...(model ? { model } : {}), ...(voice ? { voice } : {}) }); setTts((t) => { const { pending: _p, fallback: _f, ...rest } = t; return engine === 'pocket' ? { ...rest, engine, pending: 'pocket', ...(voice ? { voice } : {}) } : { ...rest, engine: 'piper', active: 'piper' }; }); }}
            onPlay={(model, voice) => { record({ type: 'tts_sample', action: 'play', model, voice }); setSample({ status: 'playing', voice }); }}
            onStop={(model, voice) => { record({ type: 'tts_sample', action: 'stop', model, voice }); setSample({ status: 'done', voice }); }}
          />
        )}
      />
    </div></main></div>
  );
}
