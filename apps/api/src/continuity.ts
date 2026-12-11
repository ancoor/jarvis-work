/**
 * Keeping a conversation natural when the model changes (docs/architecture/active-model.md section 3). The history is stored on
 * the server and is model-agnostic, so a switch needs three things: noticing it, telling the new model to carry on (once), and
 * leaving a quiet line in the transcript. Pure, so the rules are tested apart from the route.
 */
import type { StoredMessage } from '@jarvis/database';
import { switchedText } from './model-label.ts';

/** Appended to the system prompt on the first request after a switch only. */
export const CONTINUE_NOTE =
  'The conversation above was held with a different assistant model; you are now answering as JARVIS on a new model. Continue exactly where it left off. Do not introduce yourself, do not greet the user again, and do not mention the change of model unless asked. Keep the same language, tone and formatting as the earlier assistant replies, and treat them as your own words.';

/** The model that wrote the last assistant answer, if it is known (rows from before model tracking have none). */
export function lastAnswerModel(rows: readonly StoredMessage[]): string | undefined {
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]!;
    if (r.role === 'assistant' && !r.kind) return r.modelId;
  }
  return undefined;
}

/** A switch: the last answer came from a model that is not the one about to answer. Unknown history is never a switch. */
export function isSwitch(previous: string | undefined, next: string | undefined): boolean {
  return !!previous && !!next && previous !== next;
}

/** The system prompt for this request: the continue note is added only right after a switch. */
export function withContinueNote(system: string, switched: boolean): string {
  return switched ? `${system}\n\n${CONTINUE_NOTE}` : system;
}

/** One marker per switch: not again if the last row is already a marker to this model. */
export function needsMarker(rows: readonly StoredMessage[], toModelId: string): boolean {
  const last = [...rows].reverse().find((r) => r.role !== 'user');
  return !(last?.kind === 'model_changed' && last.meta?.['toModelId'] === toModelId);
}

export function markerRow(args: { fromModelId: string; toModelId: string; toLabel: string; mode: string }) {
  return {
    role: 'system' as const,
    kind: 'model_changed' as const,
    content: [{ type: 'text' as const, text: switchedText(args.toLabel) }],
    meta: { fromModelId: args.fromModelId, toModelId: args.toModelId, toLabel: args.toLabel, mode: args.mode },
    trust: 'system' as const,
  };
}

/** The most memory a chat will budget for, whatever a model advertises. */
export const MAX_CHAT_WINDOW = 200_000;
const MIN_WINDOW = 1_024;

/**
 * How much memory to plan the history around. A pinned model is exact (its own window, so a small model is never overflowed).
 * With Auto several models may answer, so the guess for the mode is a floor and the smallest real window can only raise it.
 */
export function chatWindow(input: { pinned: boolean; contextWindow?: number | undefined; minContextWindow?: number | undefined; floor: number }): number {
  const cap = (n: number) => Math.min(MAX_CHAT_WINDOW, Math.max(MIN_WINDOW, n));
  if (input.pinned && input.contextWindow && input.contextWindow > 0) return cap(input.contextWindow);
  const real = input.minContextWindow && input.minContextWindow > 0 ? input.minContextWindow : input.contextWindow ?? 0;
  return cap(Math.max(input.floor, Math.min(real, MAX_CHAT_WINDOW)));
}
