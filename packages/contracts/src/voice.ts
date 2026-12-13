/**
 * Voice session protocol (spec Module 04). The desktop shell and the local
 * voice sidecar exchange these typed events over a WebSocket. Audio stays local
 * in every mode: only the recognised text reaches an LLM (which may be cloud in
 * Free/Paid). These types describe the turn-taking, not the audio transport.
 */

/** The shell's view of a voice turn. */
export type VoiceState =
  | 'idle' // not listening
  | 'listening' // VAD armed, capturing user speech
  | 'thinking' // user turn finalised, LLM generating
  | 'speaking'; // TTS playing the assistant turn

/** Events the sidecar emits up to the shell, or the shell injects (activate/cancel). */
export type VoiceEvent =
  | { type: 'activate'; source: 'wake_word' | 'hotkey' | 'push_to_talk' | 'conversation' } // begin listening
  | { type: 'vad_speech_start' } // user started speaking
  | { type: 'vad_speech_end' } // user paused long enough to end the turn
  | { type: 'partial_transcript'; text: string } // interim STT
  | { type: 'final_transcript'; text: string } // settled user turn
  | { type: 'llm_first_token' } // assistant began producing output
  | { type: 'llm_done' } // assistant finished producing output
  | { type: 'tts_start' } // audio playback began
  | { type: 'tts_done' } // audio playback finished
  | { type: 'barge_in' } // user spoke while the assistant was speaking
  | { type: 'cancel' } // user/shell aborted the current turn
  | { type: 'sleep' } // return to idle (timeout or explicit)
  | { type: 'error'; code: string; message: string };

/** Side effects the shell/sidecar must perform in response to a transition. */
export type VoiceEffect =
  | 'start_capture' // arm VAD + STT
  | 'stop_capture' // disarm VAD + STT
  | 'begin_generation' // send the final transcript to the backend LLM
  | 'cancel_generation' // abort an in-flight LLM request
  | 'stop_playback' // cut TTS audio immediately (barge-in/cancel)
  | 'play_error'; // surface an error cue

export interface VoiceTransition {
  state: VoiceState;
  effects: readonly VoiceEffect[];
}

/**
 * Shell → sidecar commands that stream the assistant's reply into local TTS
 * (ADR-0006). The sidecar owns the audio; the shell owns the conversation and
 * forwards the backend's text as it arrives. The first `speak` of a turn is the
 * turn's first token; `speak_end` closes the reply (no `speak` at all = a
 * silent, e.g. tool-only, turn).
 */
export type VoiceCommand =
  | { type: 'speak'; text: string }
  | { type: 'speak_end' }
  | { type: 'set_wake_word'; enabled: boolean } // arm or disarm "Hey Jarvis"
  | { type: 'set_interrupt'; enabled: boolean } // let the listener talk over JARVIS to cut in
  | { type: 'set_dnd'; enabled: boolean } // do not disturb: ignore the wake word
  | { type: 'enroll_start' } // begin voice setup (the sidecar prompts)
  | { type: 'enroll_cancel' }
  | { type: 'set_tts'; engine: TtsEngine; model?: PocketModelId; voice?: string } // choose the speaking voice (saved at once, applied between replies)
  | { type: 'tts_sample'; action: 'play' | 'stop'; model: PocketModelId; voice: string }; // audition a Pocket voice (only while idle)

/** The speaking voices: Piper is built in and the default; Pocket is an optional add-on. */
export type TtsEngine = 'piper' | 'pocket';
export type PocketModelId = 'english' | 'english_7m_2026-10' | 'english_2m_2026-10';

/** Sidecar → shell: every transition, including ones the audio pipeline raised. */
export interface VoiceServerMessage {
  state: VoiceState;
  effects: readonly VoiceEffect[];
  event: VoiceEvent;
}

/** Voice setup and wake word (P3-04, ADR-0007). */
export interface EnrollPrompt {
  kind: 'sentence' | 'wake';
  text: string;
  step: number;
  total: number;
  /** Which "Hey Jarvis" take this is (wake prompts only). */
  take?: number;
}

export interface EnrollResult {
  status: 'accepted' | 'retry';
  heard?: string;
  reason?: string;
  /** The take was kept although the wake-word model barely recognised it. */
  weak?: boolean;
}

export type VoiceEnrollBody =
  | { status: 'prompt'; prompt: EnrollPrompt; result?: EnrollResult }
  | { status: 'training'; result?: EnrollResult }
  | { status: 'done'; threshold: number; weak_takes: number }
  | { status: 'error'; message: string };

/** Sidecar → shell during voice setup. */
export interface VoiceEnrollMessage {
  enroll: VoiceEnrollBody;
}

/** Sidecar → shell: the saved voice profile (sent on connect and when it changes). */
export interface VoiceProfileMessage {
  profile: {
    wake_word?: boolean;
    /** Talking over JARVIS interrupts it. */
    interrupt?: boolean;
    enrolled?: boolean;
    /** The wake-word models are present. */
    available?: boolean;
    /** The speaking voice. Partial profile messages (e.g. after set_tts) carry only the fields that changed. */
    tts?: VoiceTtsState;
  };
}

export interface VoiceTtsState {
  /** The saved choice. A failure never changes it. */
  engine: TtsEngine;
  /** What the running pipeline speaks with; differs after a fallback. */
  active: TtsEngine;
  /** Set while a switch waits for the next reply (idle). */
  pending?: TtsEngine;
  model: PocketModelId;
  voice: string;
  /** Set when Pocket failed and JARVIS switched to Piper for now. */
  fallback?: { reason: string };
}

/** Sidecar → shell: progress of a voice sample (`tts_sample`). */
export interface VoiceSampleMessage {
  tts_sample: { status: 'preparing' | 'playing' | 'done' | 'error'; /** Which voice this is about. */ voice?: string; message?: string };
}

/** GET/POST /voice/pocket/* (token-authed HTTP on the sidecar): the setup snapshot. */
export type PocketState = 'not_installed' | 'installing' | 'installed_no_model' | 'downloading' | 'ready' | 'active';

export interface PocketTask {
  kind: 'install' | 'download' | 'remove';
  phase: 'resolving' | 'downloading' | 'installing' | 'verifying' | 'removing';
  status: 'running' | 'done' | 'error' | 'cancelled';
  doneBytes: number;
  totalBytes: number;
  /** 0..100; null when unknown. Never exact for estimated tasks. */
  percent: number | null;
  /** True when the percent is a guess (install, verify), shown as "About N%". */
  estimated: boolean;
  /** Rounded seconds left (downloads only, after 5 s and 3 %); null otherwise. */
  etaS: number | null;
  elapsedS: number;
  cancellable: boolean;
  error: string | null;
  errorKind: 'offline' | 'disk' | 'other' | null;
  /** Remove only: bytes freed. */
  freedBytes: number | null;
}

export interface PocketStatus {
  state: PocketState;
  installed: boolean;
  canInstall: boolean;
  installBlocker: string | null;
  engine: TtsEngine;
  model: PocketModelId;
  voice: string;
  downloadedModel: PocketModelId | null;
  /** Bytes of the chosen model and voice already on disk but not complete (a resumable download). */
  partialBytes: number;
  models: { id: PocketModelId; label: string; diskMb: number; ramMb: number; speed: string; recommended: boolean; fitsMemory: boolean }[];
  voices: { id: string; label: string; licence: 'CC BY 4.0' | 'CC0' }[];
  memory: { availableMb: number; totalMb: number };
  /** The running task, or the last finished one until the next action starts. */
  task: PocketTask | null;
  diskUsedMb: number;
  credit: string;
}
