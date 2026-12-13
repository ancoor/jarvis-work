import { useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import type { VoiceState } from '@jarvis/voice';
import { Api, type ChatEvent } from '../api.ts';
import { PHONE, useMedia } from '../use-media.ts';
import { answeringLine, answerBadge, chipView, pauseActions, pauseSentence } from '../active-model.ts';
import type { ActiveModelStore } from '../use-active-model.ts';
import { Icon } from '../components/Icon.tsx';
import { explainPause, streamReply } from '../chat-turn.ts';
import { VoiceSession, type VoiceProfile } from '../voice-session.ts';
import { PocketSetup } from './PocketSetup.tsx';
import { httpPocketClient } from '../pocket-client.ts';
import type { PocketClient, TtsSampleMessage } from '../pocket-status.ts';
import { VoiceIndicator } from './VoiceIndicator.tsx';
import { VoiceSetup } from './VoiceSetup.tsx';
import { applyEnroll, type SetupView } from '../voice-setup.ts';
import { addCompactLine, applyHandoff, applyManualHandoff, dropCompactLine, markCompacting, type Entry } from '../chat/entries.ts';
import { canSend } from '../chat/phase.ts';
import { infoView } from '../chat/info.ts';
import { useChatThread } from '../chat/use-thread.ts';
import { Transcript } from '../chat/Transcript.tsx';
import { ChatInfo } from '../chat/ChatInfo.tsx';
import { ChatSwitcher } from '../chat/ChatSwitcher.tsx';
import { CompactLine, HandoffSeam } from '../chat/Seam.tsx';
import { ContextMeter } from '../chat/ContextMeter.tsx';
import { BUSY_TEXT, compactedAnnouncement, compactFailure, isSendBusy, type CompactFailure } from '../chat/memory.ts';
import { useChatMemory } from '../chat/use-memory.ts';

/** Chat with live streaming and a routing badge per answer (spec Module 03). It has no model of its own: it follows the one at the top. */
export function Chat({ api, workspaceId, active, onOpenModel }: { api: Api; workspaceId: string; active: ActiveModelStore; onOpenModel: () => void }) {
  const thread = useChatThread(api, workspaceId);
  const [sendTick, setSendTick] = useState(0);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const liveKey = useRef(0);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [voiceState, setVoiceState] = useState<VoiceState>('idle');
  const [voiceAvailable, setVoiceAvailable] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [hearing, setHearing] = useState(false);
  // Voice panel: wake word + setup (P3-04).
  const [voicePanel, setVoicePanel] = useState(false);
  const [profile, setProfile] = useState<VoiceProfile>({ wake_word: false });
  // The optional Pocket voice: its HTTP client (null until the sidecar address is known) and the latest sample progress.
  const [pocketClient, setPocketClient] = useState<PocketClient | null>(null);
  const [sampleMessage, setSampleMessage] = useState<TtsSampleMessage | null>(null);
  const [setupView, setSetupView] = useState<SetupView>({ phase: 'idle' });
  // A Private chat stays on this computer until the owner allows cloud models for it.
  const [privateChat, setPrivateChat] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const voiceRef = useRef<VoiceSession | null>(null);
  // Latest values for the voice session's callbacks (the session outlives renders).
  const latest = useRef({ workspaceId });
  latest.current = { workspaceId };
  const { setEntries } = thread;
  // Chat memory: the footer meter and "Compact now". The meter refetches when this number changes (an answer finished, a part was compacted).
  const [memTick, setMemTick] = useState(0);
  const [compacting, setCompacting] = useState(false);
  const [compactNotice, setCompactNotice] = useState<CompactFailure | null>(null);
  const [announce, setAnnounce] = useState('');
  const compactBusy = useRef(false);
  const announceFrom = useRef<{ from: unknown } | null>(null);
  const mem = useChatMemory(api, thread.conversationId, `${active.view?.rev ?? 0}|${thread.loadTick}|${memTick}`, compacting);
  const memCtx = mem.state.status === 'ready' ? mem.state.ctx : null;
  // After the owner compacts: say so once the new, lower number has landed.
  useEffect(() => {
    const p = announceFrom.current;
    if (p && memCtx && memCtx !== p.from) { announceFrom.current = null; setAnnounce(compactedAnnouncement(memCtx)); }
  }, [memCtx]);

  /** New chat is a fresh view: nothing above it. The old chat is one click away (Chats, or "Back to previous chat"). */
  function newChat() {
    if (thread.startFresh()) setPrivateChat(false);
    composerRef.current?.focus();
  }

  // A resumed chat says whether it is Private; a new one starts open.
  const currentPrivate = thread.current?.conversationId ? thread.current.privateChat : null;
  useEffect(() => { if (currentPrivate !== null) setPrivateChat(currentPrivate); }, [currentPrivate]);
  useEffect(() => { setPrivateChat(false); }, [workspaceId]);

  // The composer takes focus when the chat first opens.
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current && (thread.phase.phase === 'ready' || thread.phase.phase === 'empty')) { focused.current = true; composerRef.current?.focus(); }
  }, [thread.phase.phase]);

  /**
   * One chat turn, typed or spoken: shows it in the conversation and streams
   * the reply. `onText` also feeds the voice reply. Rejects when there is no
   * answer, so a voice turn ends with the error cue.
   */
  async function runTurn(text: string, onText: (chunk: string) => void = () => {}, signal?: AbortSignal, opts: { autoOnce?: boolean; retry?: boolean } = {}): Promise<void> {
    const ws = latest.current.workspaceId;
    if (!ws) throw new Error('no workspace yet');
    // The first load failed: find out which chat this is before sending, so a message never starts a second chat by accident.
    if (thread.phase.phase === 'error') await thread.reload();
    let convo = thread.idRef.current;
    if (!convo) {
      convo = (await api.createConversation(ws)).id;
      thread.setConversationId(convo);
      thread.firstMessageSent();
    }
    setSendTick((n) => n + 1);

    // Interrupted before anything was shown (the first turn waits for its conversation).
    signal?.throwIfAborted();

    const mk = (role: 'user' | 'assistant', t: string, extra: Partial<Entry> = {}): Entry => ({ key: `live-${++liveKey.current}`, conversationId: convo, role, text: t, ...extra });
    // A retry replaces the failed answer instead of adding a second copy of the question.
    setEntries((t) => (opts.retry ? [...t.slice(0, -1), mk('assistant', '', { pending: true })] : [...t, mk('user', text), mk('assistant', '', { pending: true })]));
    const update = (fn: (a: Entry) => Entry) =>
      setEntries((t) => t.map((turn, i) => (i === t.length - 1 ? fn(turn) : turn)));
    // The compaction line shows only if a handoff lasts longer than a short grace, so a quick one shows just the final seam.
    let grace: ReturnType<typeof setTimeout> | undefined;
    const stopGrace = () => { if (grace) { clearTimeout(grace); grace = undefined; } };
    const show = (ev: ChatEvent) => {
      // Late events of an interrupted turn must not land on the one that replaced it.
      if (signal?.aborted) return;
      // The quiet line goes above the answer that is being written.
      if (ev.type === 'switched') setEntries((t) => [...t.slice(0, -1), { key: `live-${++liveKey.current}`, conversationId: convo, role: 'marker', text: `Switched to ${ev.toLabel}. Continuing from where we were.` }, t[t.length - 1]!]);
      else if (ev.type === 'handoff_started') { stopGrace(); grace = setTimeout(() => setEntries((t) => markCompacting(t, true)), 300); }
      else if (ev.type === 'handoff') {
        stopGrace();
        // The answer continues in a new part: every later request goes there.
        thread.setConversationId(ev.conversationId);
        convo = ev.conversationId;
        setEntries((t) => applyHandoff(markCompacting(t, false), { conversationId: ev.conversationId, summary: ev.summary }));
        thread.refreshCurrent();
        setMemTick((n) => n + 1);
      }
      else if (ev.type === 'notice') update((a) => ({ ...a, notice: ev.detail }));
      else if (ev.type === 'routing') update((a) => ({ ...a, routing: { providerId: ev.providerId, modelId: ev.modelId, mode: ev.mode, ...(ev.smart ? { smart: ev.smart } : {}) } }));
      else if (ev.type === 'tool') update((a) => ({ ...a, pending: true, notice: `Using ${ev.toolId === 'gmail.search' ? 'Gmail search' : ev.toolId === 'gmail.read_thread' ? 'Gmail (reading a thread)' : ev.toolId === 'calendar.list_events' ? 'Google Calendar' : ev.toolId === 'tasks.list' ? 'your tasks' : ev.toolId === 'tasks.suggest' ? 'Tasks (adding a suggestion)' : ev.toolId}…` }));
      else if (ev.type === 'delta') { stopGrace(); update((a) => { const { notice: _n, ...rest } = a; return { ...rest, text: a.text + ev.text, pending: true, compacting: false }; }); }
      else if (ev.type === 'done') { stopGrace(); update((a) => ({ ...a, pending: false, compacting: false })); }
      else if (ev.type === 'pause') { stopGrace(); update((a) => ({ ...a, pending: false, compacting: false, pause: { options: ev.options, reason: ev.reason, ask: text, ...(ev.notice ? { why: ev.notice } : {}) }, notice: explainPause(ev) })); }
      else if (ev.type === 'error') { stopGrace(); update((a) => ({ ...a, pending: false, compacting: false, notice: `Error: ${ev.message}` })); }
    };

    // Talking over JARVIS (or Cancel) is not a failure. Marked as the abort happens,
    // while this is still the last turn: the rejection arrives after the next one starts.
    const stopped = () => update((a) => ({ ...a, pending: false, notice: 'Stopped.' }));
    signal?.addEventListener('abort', stopped, { once: true });

    try {
      await streamReply(api.sendMessage(convo, text, signal, opts), { onText, onEvent: show });
      setCompactNotice(null);
      setMemTick((n) => n + 1);
      // Say so when this chat is Private (it stays on this computer); the info popover follows the chat too.
      const done = convo;
      void api.conversation(done).then((r) => { if (thread.idRef.current === done) setPrivateChat(r.privateChat); }).catch(() => {});
      thread.refreshCurrent();
      active.refresh();
    } catch (e) {
      stopGrace();
      if (!signal?.aborted) update((a) => ({ ...a, pending: false, compacting: false, notice: a.notice ?? (e instanceof Error ? e.message : String(e)) }));
      throw e;
    } finally {
      stopGrace();
      signal?.removeEventListener('abort', stopped);
    }
  }

  /** The chosen model could not answer: do what the owner picked, then try this message again. */
  async function onPause(actionId: string, text: string) {
    if (actionId === 'choose_model') { onOpenModel(); return; }
    if (busy) return;
    if (actionId === 'switch_task_to_free' && !(await active.choose({ mode: 'free', pin: null }))) return;
    if (actionId === 'switch_task_to_local' && !(await active.choose({ mode: 'local', pin: null }))) return;
    setBusy(true);
    try { await runTurn(text, () => {}, undefined, { retry: true, ...(actionId === 'try_auto_once' ? { autoOnce: true } : {}) }); } catch { /* shown on the turn */ } finally { setBusy(false); }
  }

  async function allowCloud() {
    const id = thread.idRef.current;
    if (!id) return;
    try { await api.allowCloud(id); setPrivateChat(false); active.refresh(); } catch (e) { setVoiceError(e instanceof Error ? e.message : String(e)); }
  }

  async function send() {
    const text = input.trim();
    if (!text || busy || compacting || !workspaceId || !canSend(thread.phase)) return;
    setInput('');
    setBusy(true);
    try {
      await runTurn(text);
    } catch (e) {
      // JARVIS is still answering or compacting this chat: nothing was sent, so the question goes back into the box.
      if (isSendBusy(e)) {
        setEntries((t) => t.slice(0, -2));
        setInput((cur) => cur || text);
        setCompactNotice({ kind: 'busy', text: BUSY_TEXT, retry: false });
      }
      // otherwise already shown on the turn
    } finally {
      setBusy(false);
    }
  }

  /** "Compact now": JARVIS writes a summary and the chat goes on in a new part. The same live line as the automatic path, then the seam. */
  async function compactNow() {
    const id = thread.idRef.current;
    if (!id || busy || compactBusy.current) return;
    compactBusy.current = true;
    setCompacting(true);
    setCompactNotice(null);
    setAnnounce('');
    setEntries(addCompactLine);
    setSendTick((n) => n + 1);
    composerRef.current?.focus();
    try {
      const r = await api.compactChat(id);
      announceFrom.current = { from: memCtx };
      thread.setConversationId(r.conversationId);
      setEntries((t) => applyManualHandoff(t, r));
      thread.refreshCurrent();
    } catch (e) {
      setEntries(dropCompactLine);
      const f = compactFailure(e);
      setCompactNotice(f);
      // This part is no longer the chat's head: find the current one instead of compacting an old part.
      if (f.kind === 'not_current') void thread.reload();
    } finally {
      compactBusy.current = false;
      setCompacting(false);
      setMemTick((n) => n + 1);
      composerRef.current?.focus();
    }
  }

  // Local voice (ADR-0006): the sidecar owns the audio; spoken turns run through
  // runTurn like typed ones, so they appear here with the same routing and mode
  // guarantees.
  const runTurnRef = useRef(runTurn);
  runTurnRef.current = runTurn;
  useEffect(() => {
    let session: VoiceSession | null = null;
    let cancelled = false;
    void Api.voiceUrl()
      .then((url) => {
        if (cancelled || !url) return;
        session = new VoiceSession({
          url,
          generate: (text, onText, signal) => runTurnRef.current(text, onText, signal),
          onState: (st) => {
            setVoiceState(st);
            if (st === 'listening') setVoiceError(null);
            if (st !== 'listening') setHearing(false);
          },
          onEvent: (e) => {
            if (e.type === 'vad_speech_start') setHearing(true);
            else if (e.type === 'vad_speech_end') setHearing(false);
          },
          onError: (_code, message) => setVoiceError(message),
          onProfile: (p) => setProfile((prev) => ({ ...prev, ...p })),
          onSample: (m) => setSampleMessage({ ...m }),
          onEnroll: (body) => setSetupView((v) => applyEnroll(v, body)),
        });
        session.start();
        voiceRef.current = session;
        void Api.voiceHttp().then((h) => { if (!cancelled && h) setPocketClient(httpPocketClient(h.base, h.token)); }).catch(() => {});
        setVoiceAvailable(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      session?.stop();
      voiceRef.current = null;
    };
  }, []);

  /** Idle: listen. Speaking: interrupt. Listening/thinking: cancel. */
  function toggleVoice() {
    const v = voiceRef.current;
    if (!v) return;
    if (v.state === 'idle') v.activate('hotkey');
    else if (v.state === 'speaking') v.bargeIn();
    else v.cancel();
  }
  const toggleRef = useRef(toggleVoice);
  toggleRef.current = toggleVoice;

  // Global hotkey (Ctrl+Shift+Space), registered by the shell.
  useEffect(() => {
    const off = listen('jarvis://voice-hotkey', () => toggleRef.current());
    return () => {
      void off.then((unlisten) => unlisten());
    };
  }, []);

  // Tray: do-not-disturb from the menu, and the mic state in the tooltip.
  const [dnd, setDnd] = useState(false);
  useEffect(() => {
    const off = listen<boolean>('jarvis://dnd', (e) => {
      setDnd(e.payload);
      voiceRef.current?.setDnd(e.payload);
    });
    return () => {
      void off.then((unlisten) => unlisten());
    };
  }, []);
  useEffect(() => {
    if (!voiceAvailable) return;
    const status = dnd ? 'do not disturb' : voiceState === 'idle' ? (profile.wake_word ? 'listening for "Jarvis"' : 'idle') : voiceState;
    void invoke('set_tray_status', { status }).catch(() => {});
  }, [dnd, voiceState, profile.wake_word, voiceAvailable]);

  const chip = chipView(active.view);
  const phone = useMedia(PHONE);
  const line = answeringLine(active.view, { phone, privateChat });
  const info = thread.phase.phase === 'ready' ? infoView(thread.current) : null;
  const empty = (
    <div className="chat-empty">
      <span className="brand-mark" aria-hidden="true">J</span>
      <h2>How can I help?</h2>
      <p>Ask anything, or pick a start. I can look at your tasks, email, calendar and Slack when you ask.</p>
      <div className="chips">
        {['What is on my plate today?', 'Summarize my unread email', 'What did I miss in Slack?', 'List my coding tasks'].map((c) => <button key={c} type="button" className="chip" onClick={() => setInput(c)}>{c}</button>)}
      </div>
      {thread.previousChat && (
        <button type="button" className="link cc-back" onClick={() => thread.backToPrevious()}><Icon name="undo" size={14} />Back to previous chat</button>
      )}
    </div>
  );
  const renderEntry = (t: Entry) => {
    if (t.role === 'marker') return <div key={t.key} className="msg-marker" role="status"><span className="mk-main">{t.text.split('. ')[0]}.</span> <span className="mk-sub">{t.text.split('. ').slice(1).join('. ')}</span></div>;
    if (t.role === 'handoff') return <HandoffSeam key={t.key} summary={t.summary ?? ''} manual={!!t.manual} />;
    if (t.compacting && !t.text) return <CompactLine key={t.key} />;
    return (
      <div key={t.key} className={`msg ${t.role}${t.moved ? ' cc-moved' : ''}`}>
        {t.routing && (
          <div className="routing-badge">
            {answerBadge(t.routing, active.models)}
          </div>
        )}
        {!(t.pause && !t.text) && <div className="bubble">{t.text}{t.pending && <span className="caret">▋</span>}</div>}
        {t.pause ? (
          <div className="pause-card" role="alert">
            <p>{pauseSentence(t.pause.reason, t.pause.why)}</p>
            <div className="pause-actions">
              {pauseActions(t.pause.options).map((a) => <button key={a.id} type="button" className={a.primary ? 'primary' : 'ghost'} disabled={busy} onClick={() => void onPause(a.id, t.pause!.ask)}>{a.label}</button>)}
            </div>
          </div>
        ) : t.notice && <div className="notice">{t.notice}</div>}
      </div>
    );
  };
  return (
    <div className="chat">
      <header className="chat-head">
        <button className="ghost" onClick={() => newChat()}>New chat</button>
        {info ? <ChatInfo view={info} /> : <span className="cc-slot" aria-hidden="true" />}
        <ChatSwitcher api={api} workspaceId={workspaceId} currentId={thread.conversationId} tick={thread.listTick} onOpen={(id) => thread.openChat(id)} composerRef={composerRef} maybeChats={thread.phase.phase !== 'empty'} />
        <div className="spacer" />
        {voiceAvailable && <button className="ghost" onClick={() => setVoicePanel((o) => !o)} aria-expanded={voicePanel}>Voice</button>}
        {voiceAvailable && <VoiceIndicator state={voiceState} hearing={hearing} onToggle={toggleVoice} />}
      </header>
      {voiceError && <div className="voice-error" role="status">{voiceError}</div>}
      {voicePanel && voiceAvailable && (
        <VoiceSetup
          profile={profile}
          view={setupView}
          speaking={pocketClient && <PocketSetup client={pocketClient} tts={profile.tts} sampleMessage={sampleMessage} onSetTts={(e, m, v) => voiceRef.current?.setTts(e, m, v)} onPlay={(m, v) => voiceRef.current?.playSample(m, v)} onStop={(m, v) => voiceRef.current?.stopSample(m, v)} />}
          onToggleWake={(on) => voiceRef.current?.setWakeWord(on)}
          onToggleInterrupt={(on) => voiceRef.current?.setInterrupt(on)}
          onStart={() => { setSetupView({ phase: 'idle' }); voiceRef.current?.startEnrollment(); }}
          onCancel={() => { voiceRef.current?.cancelEnrollment(); setSetupView({ phase: 'idle' }); }}
          onClose={() => { if (setupView.phase === 'prompt' || setupView.phase === 'training') voiceRef.current?.cancelEnrollment(); setVoicePanel(false); }}
        />
      )}

      <Transcript
        phase={thread.phase} entries={thread.entries} chatStartedAt={thread.chatStartedAt ?? thread.current?.startedAt ?? null}
        loadTick={thread.loadTick} prependTick={thread.prependTick} sendTick={sendTick} streaming={busy} beforePrepend={thread.beforePrepend}
        scrollRef={scrollRef} onLoadOlder={thread.loadOlder} onRetry={() => void thread.reload()} renderEntry={renderEntry} empty={empty}
      />
      {privateChat ? (
        <div className="chat-note private" role="status">
          <Icon name="lock" size={16} /><span>Private chat. Stays on your computer.</span><span className="spacer" />
          <button type="button" className="ghost small" onClick={() => void allowCloud()}>Allow cloud models for this chat</button>
        </div>
      ) : null}

      <div className="sr-only" role="status" aria-live="polite">{announce}</div>
      <div className="composer">
        {compactNotice && (
          <div className="cc-notice" role="status">
            <span className="cc-notice-icon" aria-hidden="true"><Icon name="alert" size={16} /></span>
            <span className="cc-notice-text">{compactNotice.text}</span>
            {compactNotice.retry && <button type="button" className="link cc-notice-retry" onClick={() => void compactNow()}>Try again</button>}
            <button type="button" className="ghost cc-notice-close" aria-label="Dismiss" onClick={() => setCompactNotice(null)}><Icon name="close" size={16} /></button>
          </div>
        )}
        <div className="composer-box">
          <textarea
            ref={composerRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }}
            placeholder="Message JARVIS…  (Enter to send, Shift+Enter for a new line)"
            rows={2}
          />
          <div className="composer-bar">
            <div className="cc-foot">
              <button type="button" className="am-answering" onClick={onOpenModel} title="Change the model (Ctrl+Shift+M)" aria-label={`${answeringLine(active.view, { privateChat })}. Change the model`}>
                <Icon name={chip.lock || privateChat ? 'lock' : 'providers'} size={14} /><span className="am-answering-text">{line.startsWith('Answering with ') ? <><span className="cc-pre">Answering with </span>{line.slice(15)}</> : line}</span>
              </button>
              <ContextMeter state={mem.state} answering={busy} compacting={compacting} onCompact={() => void compactNow()} onRetry={mem.refetch} composerRef={composerRef} />
            </div>
            <button className="primary" disabled={busy || !input.trim() || !canSend(thread.phase)} {...(compacting ? { 'aria-disabled': true } : {})} onClick={() => void send()}>Send</button>
          </div>
        </div>
      </div>
    </div>
  );
}
