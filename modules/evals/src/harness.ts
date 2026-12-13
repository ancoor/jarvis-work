/**
 * Evaluation harness (Phase 5, P5-11, spec Module 20). A suite is a golden dataset plus a check
 * per case. A run gives each suite a score (share of cases passed). A change is blocked when a
 * score falls under the suite's threshold or drops below the recorded baseline, unless an
 * override with a written reason is recorded for that suite. Everything here is deterministic
 * and offline, so it runs in CI; model-graded suites plug in through the same interface.
 */
export interface CaseResult {
  pass: boolean;
  detail?: string;
}

export interface EvalSuite {
  id: string;
  description: string;
  /** Lowest acceptable score, 0..1. */
  threshold: number;
  cases: { id: string; run: () => Promise<CaseResult> | CaseResult }[];
}

export interface SuiteResult {
  suiteId: string;
  total: number;
  passed: number;
  score: number;
  failures: { id: string; detail: string }[];
}

export interface RunRecord {
  ranAt: string;
  suites: SuiteResult[];
}

/** Recorded decision to accept a lower score. `reason` is required and kept in the repo. */
export interface Override {
  suiteId: string;
  reason: string;
  /** The lowest score this override accepts. */
  acceptScore: number;
}

export async function runSuite(suite: EvalSuite): Promise<SuiteResult> {
  const failures: SuiteResult['failures'] = [];
  for (const c of suite.cases) {
    try {
      const r = await c.run();
      if (!r.pass) failures.push({ id: c.id, detail: r.detail ?? 'did not match the expected result' });
    } catch (e) {
      failures.push({ id: c.id, detail: `threw: ${e instanceof Error ? e.message : String(e)}` });
    }
  }
  const total = suite.cases.length;
  return { suiteId: suite.id, total, passed: total - failures.length, score: total === 0 ? 0 : (total - failures.length) / total, failures };
}

export async function runAll(suites: readonly EvalSuite[], now: () => Date = () => new Date()): Promise<RunRecord> {
  const results: SuiteResult[] = [];
  for (const s of suites) results.push(await runSuite(s));
  return { ranAt: now().toISOString(), suites: results };
}

export interface GateProblem {
  suiteId: string;
  message: string;
}

const pct = (n: number): string => `${(n * 100).toFixed(1)}%`;

/** Why this run must not be merged. An empty list means it may. */
export function gate(run: RunRecord, suites: readonly EvalSuite[], baseline: RunRecord | undefined, overrides: readonly Override[] = []): GateProblem[] {
  const problems: GateProblem[] = [];
  for (const r of run.suites) {
    const suite = suites.find((s) => s.id === r.suiteId);
    const override = overrides.find((o) => o.suiteId === r.suiteId && o.reason.trim().length > 0);
    const floor = override ? Math.min(override.acceptScore, suite?.threshold ?? 1) : (suite?.threshold ?? 1);
    if (r.score < floor) problems.push({ suiteId: r.suiteId, message: `score ${pct(r.score)} is under the ${pct(floor)} threshold (${r.failures.map((f) => f.id).join(', ')})` });
    const before = baseline?.suites.find((b) => b.suiteId === r.suiteId);
    if (before && r.score < before.score && !(override && r.score >= override.acceptScore)) {
      problems.push({ suiteId: r.suiteId, message: `score fell from ${pct(before.score)} to ${pct(r.score)} with no recorded override` });
    }
  }
  for (const s of suites) if (!run.suites.some((r) => r.suiteId === s.id)) problems.push({ suiteId: s.id, message: 'suite was not run' });
  return problems;
}
