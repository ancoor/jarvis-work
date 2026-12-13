/**
 * Mic/presence pill reflecting the voice session state (spec Module 04 / P3-07).
 * Purely presentational — it reads a VoiceState and shows what JARVIS is doing.
 */
import type { VoiceState } from '@jarvis/voice';

const LABEL: Record<VoiceState, string> = {
  idle: 'Voice off',
  listening: 'Listening…',
  thinking: 'Thinking…',
  speaking: 'Speaking…',
};

/**
 * `hearing` is finer than the state: while listening, it is true from the
 * moment the mic detects speech until the utterance ends, so the user can see
 * JARVIS hears them.
 */
export function VoiceIndicator({ state, hearing = false, onToggle }: { state: VoiceState; hearing?: boolean; onToggle: () => void }) {
  const active = state !== 'idle';
  const label = state === 'listening' && hearing ? 'Hearing you…' : LABEL[state];
  return (
    <button
      type="button"
      className={`voice-pill voice-${state}${state === 'listening' && hearing ? ' voice-hearing' : ''}`}
      onClick={onToggle}
      aria-pressed={active}
      title={active ? 'Stop / interrupt (Ctrl+Shift+Space)' : 'Talk to JARVIS (Ctrl+Shift+Space)'}
    >
      <span className={`voice-dot${active ? ' voice-dot-on' : ''}`} aria-hidden="true" />
      {label}
    </button>
  );
}
