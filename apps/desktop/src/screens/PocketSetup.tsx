/**
 * "Speaking voice" section of the Voice panel: pick Piper (built in) or set up the optional Pocket voice in three steps. All wording and which
 * button is the one primary action come from ../pocket-setup.ts; this only draws it and wires the clicks (HTTP for the long jobs, the voice
 * socket for the choice). Classes are prefixed vp-.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Icon } from '../components/Icon.tsx';
import { ProgressBox } from '../components/ProgressBox.tsx';
import { asModelId, freshUi, pocketView, type PocketUi, type Action, type ActionId, type Body, type Notice, type SampleState, type TaskBox } from '../pocket-setup.ts';
import type { PocketModelId } from '@jarvis/voice';
import type { EngineId, PocketClient, TtsProfile, TtsSampleMessage } from '../pocket-status.ts';
import { usePocketStatus } from '../use-pocket.ts';

const DEFAULT_TTS: TtsProfile = { engine: 'piper', active: 'piper', model: 'english', voice: 'eve' };

/** Arrow keys inside a group of role=radio buttons: move focus (and select, when asked). */
function roving(e: KeyboardEvent<HTMLElement>, select: boolean) {
  const keys = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'];
  if (!keys.includes(e.key)) return;
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]:not([disabled])'));
  if (!items.length) return;
  const at = items.indexOf(document.activeElement as HTMLElement);
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : e.key === 'ArrowRight' || e.key === 'ArrowDown' ? (at + 1) % items.length : (at - 1 + items.length) % items.length;
  e.preventDefault();
  items[next]!.focus();
  if (select) items[next]!.click();
}

export function PocketSetup({ client, tts = DEFAULT_TTS, sampleMessage, initialUi, onSetTts, onPlay, onStop }: {
  client: PocketClient | null;
  tts?: TtsProfile | undefined;
  sampleMessage?: TtsSampleMessage | null | undefined;
  /** Start with a card opened or a choice made (the design preview uses it). */
  initialUi?: Partial<PocketUi> | undefined;
  onSetTts: (engine: EngineId, model?: PocketModelId, voice?: string) => void;
  onPlay: (model: PocketModelId, voice: string) => void;
  onStop: (model: PocketModelId, voice: string) => void;
}) {
  const { status, failed, refresh } = usePocketStatus(client);
  const [ui, setUi] = useState<PocketUi>(() => ({ ...freshUi(), ...initialUi }));
  const [sample, setSample] = useState<SampleState>(() => ({ voice: sampleMessage?.voice ?? null, status: sampleMessage && sampleMessage.status !== 'done' ? sampleMessage.status : 'idle', message: sampleMessage?.message }));
  const [actionError, setActionError] = useState<string | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const titleId = useId();
  const stepRef = useRef<HTMLLIElement | null>(null);
  const lastStep = useRef<number | null>(null);
  // A sample's progress from the sidecar (the click itself already marked the chip, so the button answers at once).
  useEffect(() => {
    if (!sampleMessage) return;
    setSample((s) => ({ voice: sampleMessage.voice ?? s.voice, status: sampleMessage.status === 'done' ? 'idle' : sampleMessage.status, message: sampleMessage.message }));
  }, [sampleMessage]);

  const v = pocketView({ status, tts, sample, ui });
  const patch = (p: Partial<typeof ui>) => setUi((u) => ({ ...u, ...p }));
  const model = asModelId(status?.downloadedModel ?? status?.model ?? tts.model);

  // The open step comes into view when it changes (not on first draw).
  const now = v.flow?.steps.find((s) => s.status === 'now')?.id ?? null;
  useEffect(() => {
    if (now !== null && lastStep.current !== null && lastStep.current !== now) stepRef.current?.scrollIntoView?.({ block: 'nearest' });
    lastStep.current = now;
  }, [now]);

  const run = async (job: () => Promise<unknown>) => {
    setActionError(null);
    try { await job(); } catch (e) { setActionError(e instanceof Error ? e.message : 'That did not work. Try again.'); }
    await refresh();
  };
  const body = v.flow?.body;
  const pickedModel = body?.kind === 'models' ? (body.options.find((o) => o.checked)?.id ?? 'english') : model;
  const chosenVoice = (b: Body | null | undefined) => (b?.kind === 'voices' ? b.voices.find((c) => c.selected)?.id : undefined) ?? tts.voice ?? 'eve';

  const act = (id: ActionId) => {
    switch (id) {
      case 'install': patch({ cancelled: null, freedMb: null }); void run(() => client!.install()); break;
      case 'download': patch({ cancelled: null, changeModel: false, pickedModel: null }); void run(() => client!.download(pickedModel, ui.pickedVoice ?? status?.voice ?? tts.voice ?? 'eve')); break;
      case 'retry': {
        const t = status?.task;
        patch({ cancelled: null });
        if (t?.kind === 'remove') void run(() => client!.remove());
        else if (t?.kind === 'install' || (!t && body?.kind === 'task' && body.box.label.startsWith('Installing'))) void run(() => client!.install());
        else void run(() => client!.download(ui.pickedModel ?? status?.downloadedModel ?? pickedModel, ui.pickedVoice ?? status?.voice ?? tts.voice ?? 'eve'));
        break;
      }
      case 'cancel': {
        const t = status?.task;
        if (t) patch({ cancelled: { kind: t.kind, doneBytes: t.doneBytes, totalBytes: t.totalBytes } });
        void run(() => client!.cancel());
        break;
      }
      case 'use-pocket': onSetTts('pocket', model, chosenVoice(body)); break;
      case 'try-pocket': patch({ fallbackDismissed: true }); onSetTts('pocket', model, tts.voice); break;
      case 'use-piper': case 'keep-piper': patch({ fallbackDismissed: true }); onSetTts('piper'); break;
      case 'change-voice': patch({ changeVoice: true }); break;
      case 'keep-voice': patch({ changeVoice: false }); break;
      case 'setup-pocket': patch({ selected: 'pocket', freedMb: null }); break;
      case 'change-model': patch({ changeModel: true, pickedModel: null }); break;
      case 'keep-model': patch({ changeModel: false, pickedModel: null }); break;
      case 'copy-command': break;
    }
  };

  /** Copies a command; the button then says Copied. Falls back to the old way when the clipboard is not allowed. */
  const copy = (text: string) => {
    const done = () => patch({ copied: true });
    const old = () => { try { const t = document.createElement('textarea'); t.value = text; t.style.position = 'fixed'; t.style.opacity = '0'; document.body.appendChild(t); t.select(); const ok = document.execCommand('copy'); t.remove(); if (ok) done(); } catch { /* the command is on screen to copy by hand */ } };
    try { void navigator.clipboard.writeText(text).then(done).catch(old); } catch { old(); }
  };
  const commandBox = (text: string, primary: boolean, label = 'Copy command') => (
    <div className="vp-cmd">
      <code>{text}</code>
      <button type="button" className={`${primary ? 'primary' : 'ghost'} vp-copy`} onClick={() => copy(text)}>{ui.copied ? 'Copied' : label}</button>
    </div>
  );

  const button = (a: Action, primary: boolean) => <button key={a.id} type="button" className={primary ? 'primary' : 'ghost'} onClick={() => act(a.id)}>{a.label}</button>;

  const playChip = (id: string) => {
    const same = sample.voice === id && (sample.status === 'playing' || sample.status === 'preparing');
    if (same) { onStop(model, id); setSample({ voice: id, status: 'idle' }); return; }
    if (sample.voice && (sample.status === 'playing' || sample.status === 'preparing')) onStop(model, sample.voice);
    setSample({ voice: id, status: 'playing' });
    onPlay(model, id);
  };
  const pickVoice = (id: string) => {
    if (v.flow && body?.kind === 'voices' && (tts.engine === 'pocket' && tts.active === 'pocket')) onSetTts('pocket', model, id);
    else patch({ pickedVoice: id });
  };

  const box = (b: TaskBox) => (
    <>
      <ProgressBox label={b.label} status={b.status} value={b.value} detail={b.detail} etaS={b.etaS} error={b.error} cancelledText={b.cancelledText} retryPrimary={b.retryPrimary}
        onCancel={b.canCancel ? () => act('cancel') : undefined} onRetry={b.retry ? () => act(b.retry!.id) : undefined} retryLabel={b.retry?.label} />
      {b.command && commandBox(b.command.text, true, b.command.label)}
    </>
  );

  const renderNotice = (n: Notice) => (
    <div className={`vp-notice ${n.tone}`} role="status">
      <Icon name={n.tone === 'warn' ? 'alert' : 'check'} size={18} />
      <div className="vp-notice-text">
        <span>{n.text}</span>
        {n.details && <button type="button" className="vp-details-toggle" aria-expanded={showDetails} onClick={() => setShowDetails((s) => !s)}>Details<span className={`vp-chev${showDetails ? ' up' : ''}`} aria-hidden="true"><Icon name="chevron" size={14} /></span></button>}
        {n.details && showDetails && <span className="vp-details">{n.details}</span>}
      </div>
      {n.actions.length > 0 && <div className="vp-notice-actions">{n.actions.map((a) => button(a.action, a.primary))}</div>}
    </div>
  );

  const renderBody = (b: Body): ReactNode => {
    switch (b.kind) {
      case 'install':
        return <><p className="vp-text">{b.text}</p>{b.command && commandBox(b.command, false)}</>;
      case 'task':
        return box(b.box);
      case 'models':
        return (
          <>
            <div className="vp-models" role="radiogroup" aria-label="Voice model" onKeyDown={(e) => roving(e, true)}>
              {b.options.map((o) => (
                <button key={o.id} type="button" role="radio" aria-checked={o.checked} tabIndex={o.checked ? 0 : -1} className="vp-model" onClick={() => patch({ pickedModel: o.id })}>
                  <span className="vp-radio" aria-hidden="true" />
                  <span className="vp-model-text">
                    <span className="vp-model-top"><span className="vp-model-name">{o.name}</span>{o.recommended && <span className="vp-chip vp-chip-info">Recommended for this computer</span>}</span>
                    <span className="vp-model-note">{o.note}</span>
                    <span className="vp-model-facts">{o.diskText} · {o.ramText}</span>
                  </span>
                </button>
              ))}
            </div>
            {b.warning && <div className="vp-warn" role="status"><Icon name="alert" size={18} /><span>{b.warning}</span></div>}
          </>
        );
      case 'voices':
        return (
          <>
            <p className="vp-hint">{b.hint}</p>
            {b.warning && <div className="vp-warn" role="status"><Icon name="alert" size={18} /><span>{b.warning}</span></div>}
            <div className="vp-voices" role="radiogroup" aria-label="Voice" onKeyDown={(e) => roving(e, false)}>
              {b.voices.map((c) => (
                <div key={c.id} className={`vp-voice${c.selected ? ' on' : ''}${c.playing ? ' playing' : ''}${c.preparing ? ' preparing' : ''}`}>
                  <button type="button" role="radio" aria-checked={c.selected} tabIndex={c.selected || (!b.voices.some((x) => x.selected) && c.id === b.voices[0]!.id) ? 0 : -1} className="vp-voice-pick" onClick={() => pickVoice(c.id)}>
                    <span className="vp-voice-name">{c.name}</span>
                    {c.playing ? <span className="vp-voice-state"><span className="vp-eq" aria-hidden="true"><i /><i /><i /></span><span className="vp-voice-state-text">Playing…</span></span>
                      : c.preparing ? <span className="vp-voice-state"><span className="vp-spin" aria-hidden="true" /><span className="vp-voice-state-text">Preparing…</span></span>
                      : c.selected ? <span className="vp-voice-state"><Icon name="check" size={14} /><span className="vp-voice-state-text">Selected</span></span> : null}
                  </button>
                  <button type="button" className="vp-voice-play" aria-pressed={c.playing || c.preparing} aria-label={`Play sample of ${c.name}`} onClick={() => playChip(c.id)}>
                    <Icon name={c.playing || c.preparing ? 'stop' : 'play'} size={18} />
                  </button>
                </div>
              ))}
            </div>
            {b.sampleError && <div className="vp-warn" role="alert"><Icon name="alert" size={18} /><span>{b.sampleError}</span></div>}
          </>
        );
    }
  };

  const f = v.footer;
  const flow = v.flow;
  // Changing the engine is a different kind of action from editing it, so it sits apart (at the end of the row, or on its own line on a phone).
  const actions = flow && (flow.primary || flow.secondary.length > 0) ? <div className="vp-actions">{flow.primary && button(flow.primary, true)}{flow.secondary.filter((a) => a.id !== 'use-piper').map((a) => button(a, false))}{flow.secondary.filter((a) => a.id === 'use-piper').map((a) => <span key={a.id} className="vp-actions-end">{button(a, false)}</span>)}</div> : null;
  return (
    <section className="vp-root" aria-labelledby={titleId}>
      <header className="vp-head">
        <h3 className="vp-title" id={titleId}>Speaking voice</h3>
        <span className="vp-summary">{v.summary}</span>
      </header>

      {v.notice && renderNotice(v.notice)}
      {failed && !status && <p className="vp-text vp-quiet">The Pocket voice status isn't available right now. Piper still works.</p>}

      <div className="vp-cards" role="radiogroup" aria-label="Speaking voice engine" onKeyDown={(e) => roving(e, true)}>
        {v.cards.map((c) => (
          <button key={c.id} type="button" role="radio" aria-checked={c.checked} tabIndex={c.checked ? 0 : -1} className={`vp-card${c.checked ? ' open' : ''}${c.inUse ? ' in-use' : ''}`} onClick={() => patch({ selected: c.id })}>
            <span className="vp-card-top"><span className={`vp-radio${c.inUse ? ' live' : ''}`} aria-hidden="true" /><span className="vp-card-title">{c.title}</span><span className={`vp-chip vp-chip-${c.chip.tone}`}>{c.chip.text}</span><span className="vp-chev" aria-hidden="true"><Icon name="chevron" size={16} /></span></span>
            <span className="vp-card-blurb">{c.blurb}</span>
          </button>
        ))}
      </div>

      {flow ? (
        <>
          <ol className="vp-steps">
            {flow.steps.map((s) => (
              <li key={s.id} className={`vp-step ${s.status}`} ref={s.status === 'now' ? stepRef : undefined} aria-current={s.status === 'now' ? 'step' : undefined}>
                <div className="vp-step-head">
                  <span className="vp-step-mark" aria-hidden="true">{s.status === 'done' ? <Icon name="check" size={14} /> : s.status === 'now' ? <span className="vp-dot" /> : <Icon name="lock" size={12} />}</span>
                  <span className="vp-step-title">{s.title}</span>
                  <span className="vp-step-state">{s.status === 'done' ? 'Done' : s.status === 'now' ? 'Now' : s.stateWord}</span>
                </div>
                {s.summary && <div className="vp-step-summary">{s.summary}</div>}
                {s.status === 'now' && flow.body && (
                  <div className="vp-step-body">
                    {renderBody(flow.body)}
                    {actionError && <div className="vp-warn" role="alert"><Icon name="alert" size={18} /><span>{actionError}</span></div>}
                    {actions}
                  </div>
                )}
              </li>
            ))}
          </ol>
          {flow.warning && <div className="vp-warn" role="status"><Icon name="alert" size={18} /><span>{flow.warning}</span></div>}
          {!flow.steps.some((s) => s.status === 'now') && actions}
        </>
      ) : (
        v.piper.action ? <div className="vp-piper"><p className="vp-text">{v.piper.text}</p>{button(v.piper.action, false)}</div> : null
      )}

      <footer className="vp-foot">
        <p className="vp-credit">{f.credit}</p>
        {f.canRemove && !f.confirmRemove && (
          <button type="button" className="ghost danger small vp-remove" onClick={() => patch({ confirmRemove: true })}>Remove Pocket</button>
        )}
        {f.confirmRemove && (
          <div className="vp-confirm" role="group" aria-label="Confirm removing Pocket">
            <p>{f.freedText ? `Remove Pocket? ${f.freedText}. Piper becomes your voice.` : 'Remove Pocket? Piper becomes your voice.'}</p>
            <div className="vp-confirm-actions">
              <button type="button" className="vp-danger" onClick={() => { patch({ confirmRemove: false }); void run(async () => { const r = await client!.remove(); patch({ freedMb: r.freedMb ?? status?.diskUsedMb ?? 0, selected: null, changeModel: false, changeVoice: false, pickedModel: null, pickedVoice: null, cancelled: null }); if (tts.engine === 'pocket') onSetTts('piper'); }); }}>Remove</button>
              <button type="button" className="ghost" onClick={() => patch({ confirmRemove: false })}>Keep</button>
            </div>
          </div>
        )}
      </footer>
    </section>
  );
}
