/**
 * Voice panel (P3-04, ADR-0007): the "Hey Jarvis" switch and the voice setup
 * flow. The sidecar drives the prompts (it hears the audio); this only shows
 * them, using the tested view model in ../voice-setup.ts.
 */
import type { ReactNode } from 'react';
import type { VoiceProfile } from '../voice-session.ts';
import { Switch } from '../components/Connection.tsx';
import { promptText, type SetupView } from '../voice-setup.ts';

export function VoiceSetup({ profile, view, speaking, onToggleWake, onToggleInterrupt, onStart, onCancel, onClose }: {
  profile: VoiceProfile;
  view: SetupView;
  /** The "Speaking voice" section (PocketSetup), when the sidecar can offer it. */
  speaking?: ReactNode;
  onToggleWake: (enabled: boolean) => void;
  onToggleInterrupt: (enabled: boolean) => void;
  onStart: () => void;
  onCancel: () => void;
  onClose: () => void;
}) {
  const running = view.phase === 'prompt' || view.phase === 'training';
  const unavailable = profile.available === false;
  return (
    <section className="voice-panel" aria-label="Voice settings">
      <header className="voice-panel-head">
        <b>Voice</b>
        <button className="ghost" onClick={onClose} aria-label="Close voice settings">Close</button>
      </header>

      <div className="voice-row">
        <Switch checked={profile.wake_word ?? false} disabled={unavailable || running} label="Wake with Jarvis or Hey Jarvis" hint={unavailable ? 'The wake-word models are not installed' : 'Finish the voice setup first'} onChange={onToggleWake} />
        <span>
          Wake with "Jarvis" or "Hey Jarvis"
          <span className="muted"> JARVIS listens for the phrase on this computer only. Nothing is recorded or sent.</span>
          {unavailable && <span className="voice-note retry"> The wake-word models aren't installed (run setup with -Voice while online).</span>}
        </span>
      </div>

      <div className="voice-row">
        <Switch checked={profile.interrupt ?? true} disabled={running} label="Let me interrupt by talking" onChange={onToggleInterrupt} />
        <span>
          Let me interrupt by talking
          <span className="muted"> After JARVIS answers it keeps listening, and you can talk over it to cut in. It hangs up after about 20 seconds of silence. If it interrupts itself, use headphones or turn this off.</span>
        </span>
      </div>

      {speaking}

      <div className="voice-teach">
        <div className="voice-teach-title">Teach JARVIS your voice</div>
        <p className="muted">
          Read a few lines, then say "Hey Jarvis" and "Jarvis" a few times. This checks your microphone and tunes the wake word to your voice.
          Speak at a normal volume, about an arm's length from the mic.
          {profile.enrolled ? ' Your voice is already set up; running it again replaces it.' : ''}
        </p>

        {view.phase === 'prompt' && (
          <div className="voice-prompt" role="status" aria-live="polite">
            <div className="voice-step muted">Step {view.prompt.step} of {view.prompt.total}</div>
            <progress max={view.prompt.total} value={view.prompt.step - 1} aria-label="Setup progress" />
            <div className="voice-prompt-text">{promptText(view.prompt)}</div>
            {view.note && <div className={`voice-note ${view.note.tone}`}>{view.note.text}</div>}
            <button className="ghost" onClick={onCancel}>Cancel</button>
          </div>
        )}
        {view.phase === 'training' && <div className="voice-prompt" role="status">Training on your voice… this takes a few seconds.</div>}
        {view.phase === 'done' && (
          <div className="voice-prompt" role="status">
            Done. The wake word is on, tuned to your voice (sensitivity {view.threshold}).
            {view.weakTakes > 0 && <span className="voice-note retry"> {view.weakTakes} take{view.weakTakes === 1 ? ' was' : 's were'} unclear; if it misses you often, run setup again in a quieter spot.</span>}
          </div>
        )}
        {view.phase === 'error' && <div className="voice-note retry" role="alert">{view.message}</div>}

        {!running && <button className={speaking ? 'ghost' : 'primary'} onClick={onStart}>{view.phase === 'idle' ? 'Start voice setup' : 'Run again'}</button>}
      </div>
    </section>
  );
}
