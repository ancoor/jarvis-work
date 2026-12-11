/**
 * Reciprocal Rank Fusion (Cormack et al. 2009). Combines several ranked id
 * lists (e.g. a pgvector nearest-neighbour list and a Postgres full-text list)
 * into one ranking, without needing the underlying scores to be comparable.
 *
 * score(id) = Σ_lists weight_list / (k + rank_in_list)
 */
export interface RankedList {
  /** A label like 'vector' or 'text'; used to look up a weight. */
  source: string;
  /** Result ids, best first. Duplicates within a list are ignored after the first. */
  ids: readonly string[];
}

export interface FusionOptions {
  /** Rank-smoothing constant; 60 is the common default. Smaller favours top ranks. */
  k?: number;
  /** Per-source multipliers; default 1. */
  weights?: Record<string, number>;
  /** Cap the fused output length. */
  limit?: number;
}

export interface FusedResult {
  id: string;
  score: number;
}

export function reciprocalRankFusion(lists: readonly RankedList[], options: FusionOptions = {}): FusedResult[] {
  const k = options.k ?? 60;
  const weights = options.weights ?? {};

  const scores = new Map<string, number>();
  const firstSeen = new Map<string, number>();
  let order = 0;

  for (const list of lists) {
    const weight = weights[list.source] ?? 1;
    const seenInList = new Set<string>();
    for (let rank = 0; rank < list.ids.length; rank++) {
      const id = list.ids[rank]!;
      if (seenInList.has(id)) continue;
      seenInList.add(id);
      scores.set(id, (scores.get(id) ?? 0) + weight / (k + rank + 1));
      if (!firstSeen.has(id)) firstSeen.set(id, order++);
    }
  }

  const fused = [...scores.entries()]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score || firstSeen.get(a.id)! - firstSeen.get(b.id)!);

  return options.limit !== undefined ? fused.slice(0, options.limit) : fused;
}
