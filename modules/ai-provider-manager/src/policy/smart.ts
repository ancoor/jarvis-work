/**
 * Smart mode (ADR-0009). The owner selects "Smart"; per request, JARVIS picks
 * the concrete mode. Each candidate is still judged by its own mode's rules
 * (connectionMatchesMode, budgets, no same-provider account rotation); Smart
 * only orders the tiers.
 *
 *   offline        -> local
 *   simple talk    -> free, local          (never pays)
 *   complex work   -> paid, free, local
 *
 * Tiers the owner hasn't configured drop out, so with only a local model
 * everything stays local.
 */
import type { AiMode, Capability } from '@jarvis/contracts';

export type Complexity = 'simple' | 'complex';

export interface ComplexityInput {
  /** The latest user message. */
  text: string;
  requiredCapabilities: readonly Capability[];
}

export interface ComplexityAssessment {
  level: Complexity;
  /** Short, user-readable reasons when complex (shown on the routing badge). */
  reasons: string[];
}

const LONG_MESSAGE_CHARS = 600;

/** Asks that need a stronger model. Deliberately conservative: a miss costs quality, not money. */
const COMPLEX_ASKS: readonly [RegExp, string][] = [
  [/\b(analy[sz]e|analysis|evaluate|assess)\b/i, 'analysis'],
  [/\b(design|architect(ure)?|schema)\b/i, 'design'],
  [/\b(debug|stack ?trace|traceback|exception|error log|fix (this|my|the) (bug|code))\b/i, 'debugging'],
  [/\b(refactor|optimi[sz]e|algorithm|complexity|big[- ]o)\b/i, 'engineering'],
  [/\b(compare|trade-?offs?|pros and cons|versus|vs\.?)\b/i, 'comparison'],
  [/\b(prove|proof|derive|derivation)\b/i, 'proof'],
  [/\bstep[- ]by[- ]step\b|\bin (great )?detail\b/i, 'detailed explanation'],
  [/\b(plan|strategy|roadmap|curriculum|schedule)\b.*\b(for|to|month|week|trip|project|launch)\b/i, 'planning'],
  [/\b(write|implement|code|build)\b.*\b(function|class|program|script|code|api|component|query|test)\b/i, 'writing code'],
  [/\b(essay|report|research|literature review|whitepaper|proposal)\b/i, 'long-form writing'],
];

export function assessComplexity(input: ComplexityInput): ComplexityAssessment {
  const reasons: string[] = [];
  const text = input.text;
  if (input.requiredCapabilities.includes('reasoning')) reasons.push('needs reasoning');
  if (input.requiredCapabilities.includes('tool_calling')) reasons.push('uses tools');
  if (/```/.test(text)) reasons.push('contains code');
  if (text.length > LONG_MESSAGE_CHARS) reasons.push('long message');
  for (const [pattern, label] of COMPLEX_ASKS) {
    if (pattern.test(text) && !reasons.includes(label)) reasons.push(label);
  }
  return { level: reasons.length > 0 ? 'complex' : 'simple', reasons };
}

export interface SmartPlanInput {
  level: Complexity;
  online: boolean;
  /** Whether at least one eligible connection exists in each concrete mode. */
  available: Readonly<Record<AiMode, boolean>>;
}

/** The concrete modes to try, in order. */
export function smartPlan(input: SmartPlanInput): AiMode[] {
  const have = (m: AiMode) => input.available[m];
  if (!input.online) return have('local') ? ['local'] : [];
  if (input.level === 'complex') return (['paid', 'free', 'local'] as const).filter(have);
  const plan = (['free', 'local'] as const).filter(have);
  // Simple talk never pays when anything cheaper exists; with only paid set up, answer rather than refuse.
  return plan.length > 0 ? plan : (['paid'] as const).filter(have);
}
