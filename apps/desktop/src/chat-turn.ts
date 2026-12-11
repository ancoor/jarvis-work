/**
 * Consume one chat turn's SSE events (spec Module 03). Typed chat and voice
 * share this: every event updates the chat UI, delta text also feeds the
 * voice reply (ADR-0006). A turn without an answer (error, pause, or a stream
 * cut short) rejects, so a voice turn ends with the sidecar's error cue rather
 * than silence.
 */
import type { ChatEvent } from './api.ts';

export interface ReplyHandlers {
  onText: (chunk: string) => void;
  onEvent?: (event: ChatEvent) => void;
}

export async function streamReply(events: AsyncIterable<ChatEvent>, handlers: ReplyHandlers): Promise<void> {
  for await (const ev of events) {
    handlers.onEvent?.(ev);
    switch (ev.type) {
      case 'delta':
        handlers.onText(ev.text);
        break;
      case 'done':
        return;
      case 'error':
        throw new Error(ev.message);
      case 'pause':
        throw new Error(explainPause(ev));
      default:
        break;
    }
  }
  throw new Error('the reply stream ended early');
}

const OPTION_TEXT: Record<string, string> = {
  wait: 'try again later',
  switch_task_to_local: 'use a local model',
  switch_task_to_free: 'use a free model',
  switch_task_to_paid: 'use a paid model',
  escalate_this_request: 'allow a cloud model for this request',
};

/** A pause in plain words: what the provider said, the likely fix, the choices. */
export function explainPause(ev: Extract<ChatEvent, { type: 'pause' }>): string {
  const choices = ev.options.map((o) => OPTION_TEXT[o] ?? o);
  const tail = choices.length ? ` You can ${choices.join(', or ')} (change the model in the message box).` : '';
  if (ev.reason === 'budget_exhausted') return `Paused: this would go over your AI budget.${tail}`;
  const c = ev.cause;
  if (!c) return `No model is available for this chat in its current mode.${tail}`;
  const who = `${c.providerId} (${c.modelId})`;
  switch (c.classification) {
    case 'quota_exhausted':
      return `${who} has no remaining quota.${c.providerId === 'openai' ? ' OpenAI API keys need prepaid API credit; a ChatGPT subscription does not include API usage.' : ''}${tail}`;
    case 'rate_limited':
      return `${who} is rate-limiting requests right now.${tail}`;
    case 'authentication_failure':
      return `${who}: the API key was rejected. Check it under AI Providers.${tail}`;
    case 'network_failure':
      return `Couldn't reach ${c.providerId}. Are you offline?${tail}`;
    case 'model_unavailable':
      return `${who} isn't available on this account.${tail}`;
    default:
      return `${who} failed: ${c.message}${tail}`;
  }
}
