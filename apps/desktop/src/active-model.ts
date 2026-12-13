/**
 * The one active model, in words (docs/architecture/active-model.md section 5). Pure decisions behind the chip and the panel, so the
 * wording and the rules are tested apart from the screen. The owner never sees "mode", "pin", ids or token counts in the main text.
 */
import type { ActiveModelView, ModeSetting, PickerModel } from './api.ts';
import { pickerModels } from './model-choice.ts';

export interface Choice { mode: ModeSetting; pin: { connectionId: string; modelId: string } | null }

/** The ways to let JARVIS choose, in the order they are shown. */
export const AUTO_CHOICES: readonly { mode: ModeSetting; title: string; hint: string; recommended?: boolean }[] = [
  { mode: 'smart', title: 'Smart', hint: 'Uses your computer when offline, free models for everyday chat, paid only for hard jobs.', recommended: true },
  { mode: 'free', title: 'Free only', hint: 'Never spends money.' },
  { mode: 'paid', title: 'Paid only', hint: 'Uses your paid accounts, within your spending limits.' },
  { mode: 'local', title: 'Private', hint: 'Only on this computer. Nothing leaves it.' },
];

export const FOOTER = 'Applies to chat, research, notes and everything else. Running tasks are not changed.';
export const LEAVE_LOCAL_NOTE = 'Your earlier private messages stay on this computer except what is sent to a cloud model when you continue a chat.';

export interface ChipView {
  /** What the chip says. */
  text: string;
  /** A rule is the reason (a lock is drawn). */
  lock: boolean;
  /** Something needs a look: the words, never colour alone. */
  warn: string | null;
  /** The full sentence for the title and screen readers. */
  full: string;
}

/** What the chip says: the model that really answers HERE, not just the setting. */
export function chipView(view: ActiveModelView | null): ChipView {
  if (!view) return { text: 'Model', lock: false, warn: null, full: 'Loading the model' };
  if (view.state === 'none') return { text: 'Set up AI', lock: false, warn: 'No model can answer yet', full: 'No model can answer yet. Open Settings to set one up.' };
  const eff = view.effective;
  const lock = eff?.here === 'local_only';
  let text = eff?.label ?? view.label;
  let warn: string | null = null;
  if (view.state === 'budget_paused') { text = view.mode === 'paid' ? 'Paid paused' : text; warn = 'Your spending limit is reached'; }
  else if (view.state === 'unhealthy') warn = 'Not responding';
  else if (view.state === 'missing') warn = 'Your chosen model is gone';
  const note = eff?.note ?? null;
  const full = [`Answering with ${text}`, note && !lock ? note : null, lock ? 'Using your local model here' : null, warn].filter(Boolean).join('. ');
  return { text, lock, warn, full };
}

/** The line beside the message box: what is answering, or why nothing is. */
export const THIS_COMPUTER = ' · this computer';
/** The name without the "· this computer" suffix (a phone has no room for it; the full name stays in the labels). */
export const shortName = (text: string): string => (text.endsWith(THIS_COMPUTER) ? text.slice(0, -THIS_COMPUTER.length) : text);

export function answeringLine(view: ActiveModelView | null, o: { phone?: boolean; privateChat?: boolean } = {}): string {
  const c = chipView(view);
  if (o.privateChat && view?.state !== 'none') return 'Answering with your local model';
  if (!view) return 'Checking the model';
  if (view.state === 'none') return 'No model is set up yet';
  if (view.state === 'budget_paused') return 'Paid models are paused: spending limit reached';
  if (view.state === 'unhealthy') return `${c.text} is not responding`;
  if (c.lock) return 'Answering with your local model';
  return `Answering with ${o.phone ? shortName(c.text) : c.text}`;
}

export function isCurrent(view: ActiveModelView | null, c: Choice): boolean {
  if (!view) return false;
  return view.mode === c.mode && (view.pin?.connectionId ?? null) === (c.pin?.connectionId ?? null) && (view.pin?.modelId ?? null) === (c.pin?.modelId ?? null);
}

export interface Group { id: 'local' | 'free' | 'paid'; title: string; rows: PickerModel[] }

const GROUPS: readonly { id: Group['id']; title: string }[] = [
  { id: 'local', title: 'On this computer' },
  { id: 'free', title: 'Free online' },
  { id: 'paid', title: 'Paid online' },
];

/** Models by where they run; dated snapshots are hidden when the plain name is listed; a filter narrows by name or place. */
export function groupModels(models: readonly PickerModel[], query = ''): Group[] {
  const q = query.trim().toLowerCase();
  const matches = (m: PickerModel) => !q || `${m.displayName ?? m.modelId} ${m.label}`.toLowerCase().includes(q);
  return GROUPS.map((g) => ({ ...g, rows: pickerModels(models.filter((m) => m.mode === g.id)).filter(matches) })).filter((g) => g.rows.length > 0);
}

/** The small facts under a model's name: what it can do, and why it cannot be used right now. */
export function rowTags(m: PickerModel): string[] {
  const tags: string[] = [];
  if (m.capabilities?.includes('vision')) tags.push('Understands images');
  if ((m.contextWindow ?? 0) >= 100_000) tags.push('Long conversations');
  return tags;
}

export const WHY_NOT_HERE: Record<string, string> = {
  local_only: 'This workspace stays on your computer',
  workspace_mode: 'This workspace uses another kind of model',
  provider_not_allowed: 'This workspace does not allow this provider',
};

/** One line saying what is wrong with a model, or null when it is fine. */
export function rowProblem(m: PickerModel): string | null {
  if (m.allowedHere && !m.allowedHere.ok) return WHY_NOT_HERE[m.allowedHere.reason ?? ''] ?? 'Not available in this workspace';
  if (m.healthy === false) return 'Not responding';
  return null;
}

/** Going from Private (this computer only) to anything online: say once what that means, in one sentence. */
export function needsLeaveLocalNote(view: ActiveModelView | null, next: Choice): boolean {
  if (!view) return false;
  return view.mode === 'local' && next.mode !== 'local';
}

/** The sentence a screen reader hears after a choice. */
export function announcement(view: ActiveModelView): string {
  return view.pin && view.modelName ? `Now using ${view.modelName}` : `Now using ${view.label.toLowerCase().replace(/^smart$/, 'Smart')}`;
}

/** The words above the list: what the two halves are. */
export const PANEL_LEAD = 'Pick how JARVIS chooses, or lock one model.';
export const CHIP_HELP = 'Which AI answers. Smart = JARVIS chooses.';

/** The line over an answer: the model in plain words and where it ran, e.g. "Gemini 2.5 Flash · free". */
export function answerBadge(r: { mode: string; modelId: string }, models: readonly PickerModel[]): string {
  const name = models.find((m) => m.modelId === r.modelId)?.displayName ?? r.modelId;
  return `${name} · ${r.mode === 'local' ? 'this computer' : r.mode}`;
}

/** Settings lists the connections set aside for particular work: they keep beating the chosen model. */
export function assignmentLines(view: ActiveModelView | null): string[] {
  if (!view) return [];
  return view.assignments.flatMap((a) => {
    const names = a.purposes.map((p) => p.label);
    return names.length ? [`${joinWords(names)} ${names.length === 1 ? 'uses' : 'use'} ${a.label} (your rule)`] : [];
  });
}

function joinWords(xs: string[]): string {
  return xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`;
}

/** The buttons shown when a chosen model could not answer a chat message. Never a silent substitution: the owner picks. */
export interface PauseAction { id: string; label: string; primary?: boolean }
export function pauseActions(options: readonly string[]): PauseAction[] {
  const out: PauseAction[] = [];
  const has = (o: string) => options.includes(o);
  if (has('try_auto_once')) out.push({ id: 'try_auto_once', label: 'Answer this message another way', primary: true });
  const noAuto = !has('try_auto_once');
  if (has('wait')) out.push({ id: 'wait', label: 'Try again' });
  if (has('switch_task_to_free')) out.push({ id: 'switch_task_to_free', label: 'Switch to free models', ...(noAuto ? { primary: true } : {}) });
  if (has('switch_task_to_local')) out.push({ id: 'switch_task_to_local', label: 'Use my computer' });
  if (has('choose_model')) out.push({ id: 'choose_model', label: 'Choose another model' });
  return out;
}

/** Why a pause happened, in one plain sentence (the details are in the pause event). */
export function pauseSentence(reason: string, notice?: { reason: string; detail: string }): string {
  if (reason === 'budget_exhausted') return 'Your spending limit is reached, so this paid model is paused.';
  if (notice?.reason === 'pin_missing_capability') return 'The model you chose cannot do what this message needs.';
  return 'The model you chose is not answering right now.';
}
