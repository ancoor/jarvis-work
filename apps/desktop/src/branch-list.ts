/**
 * What the source-branch list shows. Without a search: the default branch, the branch chosen now, and the branches made by the owner. Every
 * other branch is found by typing (a repository can have hundreds). With a search: every branch whose name contains what was typed.
 */
export type BranchTag = 'default' | 'yours';
export interface BranchRow { name: string; tags: BranchTag[] }
export interface BranchRows { rows: BranchRow[]; /** Branches not shown, and found by searching. */ hidden: number; /** A search matched more than the list can show. */ cut: number }

/** Most rows one search shows. */
export const SEARCH_LIMIT = 50;

export function branchRows(all: readonly string[], o: { value: string; defaultBranch?: string | undefined; mine?: readonly string[] | undefined; query: string }): BranchRows {
  const set = new Set(all);
  const mine = new Set((o.mine ?? []).filter((b) => set.has(b)));
  const tag = (name: string): BranchRow => ({ name, tags: [...(name === o.defaultBranch ? ['default' as const] : []), ...(mine.has(name) ? ['yours' as const] : [])] });
  const q = o.query.trim().toLowerCase();
  if (!q) {
    const names: string[] = [];
    const add = (b: string | undefined) => { if (b && set.has(b) && !names.includes(b)) names.push(b); };
    add(o.defaultBranch);
    add(o.value);
    for (const b of mine) add(b);
    return { rows: names.map(tag), hidden: all.length - names.length, cut: 0 };
  }
  const hits = all.filter((b) => b.toLowerCase().includes(q));
  // Best first: names that start with the search, then the owner's own, then the rest as listed.
  const rank = (b: string): number => (b.toLowerCase().startsWith(q) ? 0 : 2) + (mine.has(b) ? 0 : 1);
  const ordered = hits.map((b, i) => ({ b, i })).sort((x, y) => rank(x.b) - rank(y.b) || x.i - y.i).map((x) => x.b);
  return { rows: ordered.slice(0, SEARCH_LIMIT).map(tag), hidden: 0, cut: Math.max(0, ordered.length - SEARCH_LIMIT) };
}
