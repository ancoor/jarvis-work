/**
 * Shell-side voice controller (spec Module 04, ADR-0006).
 *
 * The local ML sidecar owns the audio (mic → VAD → STT, TTS → speaker) and the
 * turn-taking: it runs the shared `@jarvis/voice` reducer and reports every
 * transition as `{state, effects, event}`. The shell owns the conversation:
 * when the sidecar says `begin_generation`, the recognised text goes to the
 * backend as an ordinary chat message (routing, mode guarantees and memory all
 * apply) and the reply streams back to the sidecar as `speak` commands. Only
 * text crosses the boundary; the shell has no audio code.
 */
import type { PocketModelId, VoiceCommand, VoiceEnrollBody, VoiceEvent, VoiceProfileMessage, VoiceServerMessage, VoiceState } from '@jarvis/voice';
import type { EngineId, TtsSampleMessage } from './pocket-status.ts';

/** The saved voice profile (the contract's, including the speaking voice in `tts`). */
export type VoiceProfile = VoiceProfileMessage['profile'];

/** The subset of WebSocket this controller uses (injectable for tests). */
export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  onmessage: ((ev: { data: string }) => void) | null;
  onclose: (() => void) | null;
}

export interface VoiceSessionOptions {
  /** Sidecar control-channel URL, e.g. ws://127.0.0.1:PORT/voice?token=... */
  url: string;
  /**
   * Generate the assistant reply to a recognised utterance, calling `onText`
   * for each streamed chunk. Resolves when the reply is complete; must stop
   * when `signal` aborts.
   */
  generate: (text: string, onText: (chunk: string) => void, signal: AbortSignal) => Promise<void>;
  /** Notify the UI of state changes (idle/listening/thinking/speaking). */
  onState?: (state: VoiceState) => void;
  /** Surface an error to the UI. */
  onError?: (code: string, message: string) => void;
  /** Every sidecar event (e.g. vad_speech_start: the mic hears you). */
  onEvent?: (event: VoiceEvent) => void;
  /** The saved voice profile (on connect, and when it changes). */
  onProfile?: (profile: VoiceProfile) => void;
  /** A voice sample's progress (preparing, playing, done, or why it could not play). */
  onSample?: (sample: TtsSampleMessage) => void;
  /** Voice setup progress from the sidecar. */
  onEnroll?: (body: VoiceEnrollBody) => void;
  connect?: (url: string) => SocketLike;
}

const OPEN = 1;

type ActivationSource = Extract<VoiceEvent, { type: 'activate' }>['source'];

function parseJson(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

/** Validate a turn message; anything else is ignored. */
function asServerMessage(m: unknown): VoiceServerMessage | null {
  const x = m as Partial<VoiceServerMessage> | null;
  if (x && typeof x.state === 'string' && Array.isArray(x.effects) && x.event && typeof x.event.type === 'string') return x as VoiceServerMessage;
  return null;
}

export class VoiceSession {
  #ws: SocketLike | null = null;
  #state: VoiceState = 'idle';
  #generation: AbortController | null = null;
  readonly #opts: VoiceSessionOptions;

  constructor(opts: VoiceSessionOptions) {
    this.#opts = opts;
  }

  get state(): VoiceState {
    return this.#state;
  }

  start(): void {
    const ws = (this.#opts.connect ?? ((url) => new WebSocket(url) as unknown as SocketLike))(this.#opts.url);
    this.#ws = ws;
    ws.onmessage = (ev) => {
      if (this.#ws !== ws) return;
      const raw = parseJson(ev.data);
      if (raw && typeof raw === 'object' && 'profile' in raw && (raw as VoiceProfileMessage).profile) {
        this.#opts.onProfile?.((raw as { profile: VoiceProfile }).profile);
        return;
      }
      if (raw && typeof raw === 'object' && 'tts_sample' in raw && (raw as { tts_sample?: TtsSampleMessage }).tts_sample) {
        this.#opts.onSample?.((raw as { tts_sample: TtsSampleMessage }).tts_sample);
        return;
      }
      if (raw && typeof raw === 'object' && 'enroll' in raw && (raw as { enroll?: VoiceEnrollBody }).enroll) {
        this.#opts.onEnroll?.((raw as { enroll: VoiceEnrollBody }).enroll);
        return;
      }
      const msg = asServerMessage(raw);
      if (msg) this.#onServer(msg);
    };
    ws.onclose = () => {
      // A real WebSocket closes asynchronously: ignore a previous socket's late close.
      if (this.#ws !== ws) return;
      this.#ws = null;
      this.#abortGeneration();
      this.#setState('idle');
    };
  }

  stop(): void {
    this.send({ type: 'sleep' });
    this.#ws?.close();
    this.#ws = null;
  }

  /** Hotkey / push-to-talk / wake word: start listening. */
  activate(source: ActivationSource = 'hotkey'): void {
    this.send({ type: 'activate', source });
  }

  /** Arm or disarm "Hey Jarvis" (the wake word runs only in the sidecar, only while idle). */
  setWakeWord(enabled: boolean): void {
    this.send({ type: 'set_wake_word', enabled });
  }

  /** Let the listener talk over JARVIS to cut in (use headphones if speakers echo into the mic). */
  setInterrupt(enabled: boolean): void {
    this.send({ type: 'set_interrupt', enabled });
  }

  /** Choose the speaking voice engine (Piper or Pocket). Saved at once; the sidecar swaps it at the next reply. */
  setTts(engine: EngineId, model?: PocketModelId, voice?: string): void {
    this.send({ type: 'set_tts', engine, ...(model ? { model } : {}), ...(voice ? { voice } : {}) });
  }

  /** Speak the fixed sample sentence in a Pocket voice (only one plays at a time). */
  playSample(model: PocketModelId, voice: string): void {
    this.send({ type: 'tts_sample', action: 'play', model, voice });
  }

  stopSample(model: PocketModelId, voice: string): void {
    this.send({ type: 'tts_sample', action: 'stop', model, voice });
  }

  /** Do not disturb: the wake word is ignored until turned off. */
  setDnd(enabled: boolean): void {
    this.send({ type: 'set_dnd', enabled });
  }

  /** Begin voice setup: the sidecar prompts and listens. */
  startEnrollment(): void {
    this.send({ type: 'enroll_start' });
  }

  cancelEnrollment(): void {
    this.send({ type: 'enroll_cancel' });
  }

  /** Abort the current turn. */
  cancel(): void {
    this.send({ type: 'cancel' });
  }

  /** Explicit interruption while JARVIS is speaking (works without a headset). */
  bargeIn(): void {
    this.send({ type: 'barge_in' });
  }

  send(msg: VoiceEvent | VoiceCommand): void {
    if (this.#ws && this.#ws.readyState === OPEN) this.#ws.send(JSON.stringify(msg));
  }

  #onServer(msg: VoiceServerMessage): void {
    this.#opts.onEvent?.(msg.event);
    for (const effect of msg.effects) {
      switch (effect) {
        case 'begin_generation':
          if (msg.event.type === 'final_transcript') this.#generate(msg.event.text);
          break;
        case 'cancel_generation':
        case 'stop_playback':
          this.#abortGeneration();
          break;
        case 'play_error': {
          const e = msg.event.type === 'error' ? msg.event : { code: 'voice_error', message: 'The voice turn failed.' };
          this.#opts.onError?.(e.code, e.message);
          break;
        }
        default:
          // start_capture / stop_capture are the sidecar's own audio effects.
          break;
      }
    }
    this.#setState(msg.state);
  }

  #generate(text: string): void {
    this.#abortGeneration();
    const ac = new AbortController();
    this.#generation = ac;
    const live = () => this.#generation === ac && !ac.signal.aborted;
    this.#opts
      .generate(text, (chunk) => { if (live() && chunk) this.send({ type: 'speak', text: chunk }); }, ac.signal)
      .then(
        () => { if (live()) { this.#generation = null; this.send({ type: 'speak_end' }); } },
        (e: unknown) => { if (live()) { this.#generation = null; this.send({ type: 'error', code: 'generation_failed', message: String(e) }); } },
      );
  }

  #abortGeneration(): void {
    this.#generation?.abort();
    this.#generation = null;
  }

  #setState(state: VoiceState): void {
    if (state !== this.#state) {
      this.#state = state;
      this.#opts.onState?.(state);
    }
  }
}
