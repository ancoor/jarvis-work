/**
 * Plain names for models and for the owner's choice, for the chip, the panel and the transcript line.
 * Model ids are an implementation detail ("qwen3:4b-instruct"); the owner sees "Qwen3 4B".
 */
import type { AiMode, ModeSetting } from '@jarvis/contracts';

const DATE_SUFFIX = /[-_](\d{8}|\d{4}-\d{2}-\d{2})$/;
/** Words that say nothing to the owner. */
const NOISE = new Set(['instruct', 'latest', 'it', 'chat', 'preview', 'gguf', 'q4', 'q5', 'q8']);
const UPPER = new Set(['gpt', 'llm', 'ai']);

/** "qwen3:4b-instruct" -> "Qwen3 4B", "claude-sonnet-5-20260101" -> "Claude Sonnet 5", "gpt-5-mini" -> "GPT-5 mini". */
export function friendlyModelName(modelId: string): string {
  let id = modelId.trim();
  // A local model is often a file ("C:\Users\me\models\qwen3 4B Instruct.gguf"): the name is the file, without its folder or extension.
  id = id.slice(Math.max(id.lastIndexOf('/'), id.lastIndexOf('\\')) + 1).replace(/\.(gguf|bin|safetensors)$/i, '');
  id = id.replace(DATE_SUFFIX, '');
  const words = id.split(/[-_:\s]+/).filter((w) => w && !NOISE.has(w.toLowerCase()));
  if (words.length === 0) return modelId;
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const lower = w.toLowerCase();
    if (UPPER.has(lower)) {
      // "gpt-5" reads as "GPT-5"
      const next = words[i + 1];
      if (next && /^\d/.test(next)) { out.push(`${lower.toUpperCase()}-${next}`); i++; } else out.push(lower.toUpperCase());
    } else if (/^\d+(\.\d+)?[bm]$/i.test(w)) out.push(w.toUpperCase());
    else if (/^\d/.test(w)) out.push(w);
    else out.push(w[0]!.toUpperCase() + w.slice(1));
  }
  return out.join(' ');
}

export const MODE_LABEL: Record<ModeSetting, string> = { smart: 'Smart', free: 'Free models', paid: 'Paid models', local: 'On this computer' };

/** Where a model runs, in the owner's words. */
export function whereLabel(mode: AiMode): string {
  return mode === 'local' ? 'this computer' : mode === 'free' ? 'free' : 'paid';
}

/** What the chip says for a choice: "Smart", "Free models", or "Qwen3 4B · this computer". */
export function choiceLabel(choice: { mode: ModeSetting; modelId?: string | undefined }): string {
  if (!choice.modelId) return MODE_LABEL[choice.mode];
  const name = friendlyModelName(choice.modelId);
  return choice.mode === 'local' ? `${name} · this computer` : name;
}

/** The line shown in the transcript when the model changes. */
export const switchedText = (toLabel: string): string => `Switched to ${toLabel}. Continuing from where we were.`;
