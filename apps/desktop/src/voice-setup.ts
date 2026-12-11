/**
 * Voice setup view model (P3-04, ADR-0007). The sidecar drives the flow (it
 * hears the audio); this turns its enrollment messages into what the setup
 * panel shows. Pure, so it is tested apart from the UI.
 */
import type { EnrollPrompt, EnrollResult, VoiceEnrollBody } from '@jarvis/voice';

export interface SetupNote {
  tone: 'ok' | 'retry';
  text: string;
}

export type SetupView =
  | { phase: 'idle' }
  | { phase: 'prompt'; prompt: EnrollPrompt; note?: SetupNote }
  | { phase: 'training' }
  | { phase: 'done'; threshold: number; weakTakes: number }
  | { phase: 'error'; message: string };

export function promptText(p: EnrollPrompt): string {
  return p.kind === 'wake' ? `Say "${p.text}" (take ${p.take ?? 1})` : `Read aloud: ${p.text}`;
}

function noteFor(result: EnrollResult | undefined): SetupNote | undefined {
  if (!result) return undefined;
  if (result.status === 'retry') return { tone: 'retry', text: result.reason ?? 'Please try that again.' };
  if (result.weak) return { tone: 'ok', text: 'Kept, though that take was not clear to the wake-word model.' };
  return result.heard ? { tone: 'ok', text: `Heard: "${result.heard}"` } : undefined;
}

export function applyEnroll(_view: SetupView, body: VoiceEnrollBody): SetupView {
  switch (body.status) {
    case 'prompt': {
      const note = noteFor(body.result);
      return { phase: 'prompt', prompt: body.prompt, ...(note ? { note } : {}) };
    }
    case 'training':
      return { phase: 'training' };
    case 'done':
      return { phase: 'done', threshold: body.threshold, weakTakes: body.weak_takes };
    case 'error':
      return { phase: 'error', message: body.message };
  }
}
