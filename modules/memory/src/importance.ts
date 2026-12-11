/**
 * Memory importance scoring and time decay (spec Module 05, 7.7).
 *
 * importanceScore gives a stable [0,1] base score from a memory's properties.
 * effectiveImportance applies recency decay at read time, so retrieval favours
 * memories that are both important and recently relevant without rewriting rows.
 */

export type CoreMemoryCategory =
  | 'personal_fact'
  | 'preference'
  | 'professional_context'
  | 'project_context'
  | 'decision'
  | 'conversation'
  | 'task'
  | 'correction'
  | 'note';

/** The core categories, plus any a feature plug-in adds (the stored category is a plain string). */
export type MemoryCategory = CoreMemoryCategory | (string & {});

/** A category a feature plug-in adds: its salience weight, and how the extraction prompt names what it keeps. */
export interface MemoryCategoryDef {
  id: string;
  weight: number;
  hint?: string;
}

export type Provenance = 'confirmed' | 'inferred';

export interface MemoryScoringInput {
  category: MemoryCategory;
  provenance: Provenance;
  /** How many times this fact has been seen/reinforced (>= 1). */
  recurrence: number;
  isCorrection: boolean;
  /** The memory corrects a mistake the user has actually made. */
  linkedToMistake: boolean;
  /** 0..1 conceptual difficulty / salience. */
  difficulty: number;
  pinned: boolean;
}

/** Category salience priors. Higher = more worth keeping and surfacing. */
export const CORE_CATEGORY_WEIGHT: Record<CoreMemoryCategory, number> = {
  decision: 1.0,
  correction: 1.0,
  personal_fact: 0.85,
  professional_context: 0.85,
  preference: 0.8,
  project_context: 0.8,
  task: 0.65,
  note: 0.6,
  conversation: 0.4,
};

export function importanceScore(m: MemoryScoringInput, extraWeights?: Readonly<Record<string, number>>): number {
  if (m.pinned) return 1;

  const category = (CORE_CATEGORY_WEIGHT as Record<string, number>)[m.category] ?? extraWeights?.[m.category] ?? CORE_CATEGORY_WEIGHT.note;
  const provenance = m.provenance === 'confirmed' ? 1 : 0.7;
  // Diminishing returns on recurrence: 1→0, 5→~0.7, 50→~0.98.
  const recurrence = 1 - 1 / Math.max(1, m.recurrence);
  const correction = m.isCorrection ? (m.linkedToMistake ? 1 : 0.6) : 0;
  const difficulty = clamp01(m.difficulty);

  // Weighted blend, then gated by provenance so inferred facts never dominate.
  const raw =
    0.4 * category +
    0.25 * recurrence +
    0.2 * correction +
    0.15 * difficulty;

  return clamp01(raw * provenance + (m.provenance === 'confirmed' ? 0.08 : 0));
}

export interface DecayInput {
  createdAtMs: number;
  lastAccessedMs: number;
  now: number;
  /** Pinned/confirmed-critical memories can skip decay. */
  noDecay?: boolean;
  /** Half-life of the recency bonus, in days. Default 60. */
  halfLifeDays?: number;
  /** Importance never decays below this fraction of its base. Default 0.5. */
  floor?: number;
}

export function effectiveImportance(baseScore: number, d: DecayInput): number {
  if (d.noDecay) return baseScore;
  const halfLife = (d.halfLifeDays ?? 60) * 24 * 3600 * 1000;
  const floor = d.floor ?? 0.5;
  const ageMs = Math.max(0, d.now - d.lastAccessedMs);
  const decay = Math.pow(0.5, ageMs / halfLife); // 1 at age 0, →0 as age grows
  const factor = floor + (1 - floor) * decay; // in [floor, 1]
  return clamp01(baseScore * factor);
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}
