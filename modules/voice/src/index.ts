/**
 * Voice session turn-taking reducer (spec Module 04). A pure function from
 * (state, event) to the next state plus the side effects the shell/sidecar must
 * run. Keeping this logic pure and transport-free lets the hard part — barge-in
 * and cancellation — be tested without audio hardware. The Pipecat sidecar and
 * the Tauri shell both drive their behaviour from these transitions.
 */
import type { VoiceState, VoiceEvent, VoiceEffect, VoiceTransition } from '@jarvis/contracts';

export type { VoiceState, VoiceEvent, VoiceEffect, VoiceTransition, VoiceCommand, VoiceServerMessage, VoiceEnrollMessage, VoiceEnrollBody, VoiceProfileMessage, VoiceTtsState, VoiceSampleMessage, TtsEngine, PocketModelId, PocketState, PocketTask, PocketStatus, EnrollPrompt, EnrollResult } from '@jarvis/contracts';

export const initialVoiceState: VoiceState = 'idle';

const stay = (state: VoiceState): VoiceTransition => ({ state, effects: [] });
const to = (state: VoiceState, ...effects: VoiceEffect[]): VoiceTransition => ({ state, effects });

export function voiceReducer(state: VoiceState, event: VoiceEvent): VoiceTransition {
  // Errors and explicit cancel are handled uniformly from any state.
  if (event.type === 'error') {
    return to('idle', ...teardown(state), 'play_error');
  }
  if (event.type === 'cancel') {
    return to('idle', ...teardown(state));
  }
  if (event.type === 'barge_in') {
    // The user spoke over us: stop whatever is in flight and listen afresh.
    return to('listening', ...teardown(state), 'start_capture');
  }

  switch (state) {
    case 'idle':
      if (event.type === 'activate') return to('listening', 'start_capture');
      return stay('idle');

    case 'listening':
      if (event.type === 'final_transcript') {
        if (event.text.trim().length === 0) return to('idle', 'stop_capture');
        return to('thinking', 'stop_capture', 'begin_generation');
      }
      if (event.type === 'sleep') return to('idle', 'stop_capture');
      // vad_speech_start / vad_speech_end / partial_transcript: keep listening.
      return stay('listening');

    case 'thinking':
      if (event.type === 'llm_first_token') return to('speaking');
      if (event.type === 'llm_done') return to('idle'); // finished with no audio (e.g. tool-only turn)
      return stay('thinking');

    case 'speaking':
      if (event.type === 'tts_done') return to('idle');
      // A fresh activation while speaking is ignored; barge_in (handled above) is the path in.
      return stay('speaking');
  }
}

/** Effects to unwind whatever is active in the current state. */
function teardown(state: VoiceState): VoiceEffect[] {
  switch (state) {
    case 'listening':
      return ['stop_capture'];
    case 'thinking':
      return ['cancel_generation'];
    case 'speaking':
      return ['stop_playback'];
    case 'idle':
      return [];
  }
}

/** Fold a sequence of events, accumulating the effects emitted along the way. */
export function reduceSequence(
  start: VoiceState,
  events: readonly VoiceEvent[],
): { state: VoiceState; effects: VoiceEffect[] } {
  let state = start;
  const effects: VoiceEffect[] = [];
  for (const e of events) {
    const t = voiceReducer(state, e);
    state = t.state;
    effects.push(...t.effects);
  }
  return { state, effects };
}

/**
 * P3-06 Voice backend selection. Local STT+TTS is the default and the only
 * backend permitted in Local Mode; cloud speech-to-speech (OpenAI Realtime) is
 * an explicit Paid-only opt-in. The invariant this enforces: audio never leaves
 * the machine in Local Mode.
 */
export type VoiceBackend = 'local' | 'cloud_realtime' | 'none';

export interface VoiceBackendRequest {
  mode: 'free' | 'paid' | 'local';
  preference: VoiceBackend | undefined;
  localAvailable: boolean;
  cloudAvailable: boolean;
}

export interface VoiceBackendChoice {
  backend: VoiceBackend;
  /** Set when the chosen backend differs from the request, explaining why. */
  reason?: string;
}

export function selectVoiceBackend(req: VoiceBackendRequest): VoiceBackendChoice {
  const wantsCloud = req.preference === 'cloud_realtime';

  if (req.mode === 'local') {
    // Hard rule: never route audio off the machine in Local Mode.
    if (req.localAvailable) {
      return wantsCloud
        ? { backend: 'local', reason: 'Local Mode keeps audio on your machine; cloud voice is not used.' }
        : { backend: 'local' };
    }
    return { backend: 'none', reason: 'No local voice stack is available, and Local Mode will not use the cloud.' };
  }

  if (wantsCloud) {
    if (req.mode !== 'paid') {
      return req.localAvailable
        ? { backend: 'local', reason: 'Cloud speech-to-speech is a Paid-mode option; using the local voice stack.' }
        : { backend: 'none', reason: 'Cloud speech-to-speech is a Paid-mode option and no local voice stack is available.' };
    }
    if (req.cloudAvailable) return { backend: 'cloud_realtime' };
    return req.localAvailable
      ? { backend: 'local', reason: 'The cloud voice service is unavailable; using the local voice stack.' }
      : { backend: 'none', reason: 'No voice backend is available.' };
  }

  if (req.localAvailable) return { backend: 'local' };
  if (req.mode === 'paid' && req.cloudAvailable) return { backend: 'cloud_realtime', reason: 'No local voice stack; using cloud speech-to-speech.' };
  return { backend: 'none', reason: 'No local voice stack is available.' };
}

/**
 * P3-08 Voice latency (spec 3.4 / Module 04). Pure measurement over the
 * timestamped voice events a session produced, so the latency pass on the real
 * box and any regression check share one definition of "end of speech → first
 * audio". End of speech is the last `vad_speech_end`; first audio is the first
 * `tts_start` of the turn.
 */
export const VOICE_FIRST_AUDIO_BUDGET_MS = 1200;

/** Spec 3.4: first audio *under* 1.2 s, so exactly 1.2 s misses. */
const withinBudget = (ms: number) => ms < VOICE_FIRST_AUDIO_BUDGET_MS;

export interface TimedVoiceEvent {
  /** Milliseconds on a monotonic clock (e.g. performance.now()). */
  at: number;
  event: VoiceEvent;
}

/** `silent`: the assistant finished without audio (e.g. a tool-only turn). */
export type VoiceTurnOutcome = 'spoke' | 'silent' | 'interrupted' | 'cancelled' | 'error' | 'incomplete';

export interface VoiceTurnLatency {
  /** What opened the turn: an activation source, or a barge-in. */
  source: Extract<VoiceEvent, { type: 'activate' }>['source'] | 'barge_in';
  outcome: VoiceTurnOutcome;
  endOfSpeechToTranscriptMs?: number;
  endOfSpeechToFirstTokenMs?: number;
  endOfSpeechToFirstAudioMs?: number;
  activateToFirstTokenMs?: number;
  activateToFirstAudioMs?: number;
  /** Undefined when the turn never produced audio. */
  withinBudget?: boolean;
}

interface OpenTurn {
  source: VoiceTurnLatency['source'];
  start: number;
  endOfSpeech?: number;
  transcript?: number;
  firstToken?: number;
  firstAudio?: number;
  audioDone?: boolean;
  outcome: VoiceTurnOutcome;
}

/** Split a session timeline into turns and measure each. */
export function measureVoiceTurns(timeline: readonly TimedVoiceEvent[]): VoiceTurnLatency[] {
  const turns: VoiceTurnLatency[] = [];
  let open: OpenTurn | undefined;
  const close = (outcome?: VoiceTurnOutcome) => {
    if (!open) return;
    if (outcome) open.outcome = outcome;
    turns.push(toTurnLatency(open));
    open = undefined;
  };

  for (const { at, event } of [...timeline].sort((a, b) => a.at - b.at)) {
    switch (event.type) {
      case 'activate':
        // The reducer ignores an activation while speaking; so does the measurement.
        if (open && open.firstAudio !== undefined && !open.audioDone) break;
        close();
        open = { source: event.source, start: at, outcome: 'incomplete' };
        break;
      case 'barge_in':
        close('interrupted');
        open = { source: 'barge_in', start: at, outcome: 'incomplete' };
        break;
      case 'vad_speech_end':
        if (open && open.transcript === undefined) open.endOfSpeech = at;
        break;
      case 'final_transcript':
        if (open) open.transcript ??= at;
        break;
      case 'llm_first_token':
        if (open) open.firstToken ??= at;
        break;
      case 'tts_start':
        if (open) {
          open.firstAudio ??= at;
          open.outcome = 'spoke';
        }
        break;
      case 'tts_done':
        if (open) open.audioDone = true;
        break;
      case 'llm_done':
        if (open && open.firstAudio === undefined) open.outcome = 'silent';
        break;
      case 'cancel':
        close('cancelled');
        break;
      case 'error':
        close('error');
        break;
      case 'sleep':
        close();
        break;
      default:
        break;
    }
  }
  close();
  return turns;
}

function toTurnLatency(o: OpenTurn): VoiceTurnLatency {
  const since = (from: number | undefined, to: number | undefined) =>
    from === undefined || to === undefined ? undefined : to - from;
  const firstAudio = since(o.endOfSpeech, o.firstAudio);
  const out: VoiceTurnLatency = { source: o.source, outcome: o.outcome };
  const transcript = since(o.endOfSpeech, o.transcript);
  const token = since(o.endOfSpeech, o.firstToken);
  const activateToToken = since(o.start, o.firstToken);
  const activate = since(o.start, o.firstAudio);
  if (transcript !== undefined) out.endOfSpeechToTranscriptMs = transcript;
  if (token !== undefined) out.endOfSpeechToFirstTokenMs = token;
  if (firstAudio !== undefined) {
    out.endOfSpeechToFirstAudioMs = firstAudio;
    out.withinBudget = withinBudget(firstAudio);
  }
  if (activateToToken !== undefined) out.activateToFirstTokenMs = activateToToken;
  if (activate !== undefined) out.activateToFirstAudioMs = activate;
  return out;
}

export interface VoiceLatencySummary {
  turns: number;
  /** Turns with an end-of-speech → first-audio measurement. */
  measured: number;
  budgetMs: number;
  firstAudio: { p50Ms?: number; p95Ms?: number; maxMs?: number };
  /** p95 within budget; undefined when nothing was measured. */
  withinBudget?: boolean;
}

/**
 * Nearest-rank percentile summary of end of speech → first audio. The spec
 * names no percentile; we gate on p95 so one cold-start outlier doesn't fail a
 * session while a consistently slow box does.
 */
export function summarizeVoiceLatency(turns: readonly VoiceTurnLatency[]): VoiceLatencySummary {
  const samples = turns
    .map((t) => t.endOfSpeechToFirstAudioMs)
    .filter((v): v is number => v !== undefined)
    .sort((a, b) => a - b);
  const summary: VoiceLatencySummary = { turns: turns.length, measured: samples.length, budgetMs: VOICE_FIRST_AUDIO_BUDGET_MS, firstAudio: {} };
  if (samples.length === 0) return summary;
  const rank = (p: number) => samples[Math.max(0, Math.ceil((p / 100) * samples.length) - 1)]!;
  summary.firstAudio = { p50Ms: rank(50), p95Ms: rank(95), maxMs: samples[samples.length - 1]! };
  summary.withinBudget = withinBudget(rank(95));
  return summary;
}

/**
 * Parse the sidecar's voice trace (JSONL, one `{at, event}` per line, written
 * when JARVIS_VOICE_TRACE is set) into a timeline for `measureVoiceTurns`.
 */
export function parseVoiceTrace(text: string): TimedVoiceEvent[] {
  const timeline: TimedVoiceEvent[] = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (line.trim() === '') return;
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      throw new Error(`voice trace line ${i + 1}: not JSON`);
    }
    const r = row as { at?: unknown; event?: { type?: unknown } };
    if (typeof r.at !== 'number' || typeof r.event?.type !== 'string') {
      throw new Error(`voice trace line ${i + 1}: expected {"at": number, "event": {"type": ...}}`);
    }
    timeline.push({ at: r.at, event: r.event as VoiceEvent });
  });
  return timeline;
}
