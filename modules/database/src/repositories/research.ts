/** Postgres adapter for the research ResearchRepo port (Module 11). RLS-scoped per call. */
import type { ResearchRepo, StoredReport } from '@jarvis/research';
import type { Database } from '../session.ts';

interface Row {
  id: string; question: string; report: StoredReport['report']; sources: StoredReport['sources'];
  failures: StoredReport['failures']; model_id: string; created_at: Date;
}

const toReport = (x: Row): StoredReport => ({ id: x.id, question: x.question, report: x.report, sources: x.sources, failures: x.failures, modelId: x.model_id, createdAt: x.created_at.toISOString() });

export function scopedResearchRepo(db: Database): ResearchRepo {
  return {
    save: (u, r) => db.withUser({ userId: u }, async (tx) => {
      const res = await tx.query<Row>(
        'INSERT INTO research_reports (user_id, question, report, sources, failures, model_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, question, report, sources, failures, model_id, created_at',
        [u, r.question, JSON.stringify(r.report), JSON.stringify(r.sources), JSON.stringify(r.failures), r.modelId]);
      return toReport(res.rows[0]!);
    }),
    list: (u) => db.withUser({ userId: u }, async (tx) => {
      const res = await tx.query<{ id: string; question: string; created_at: Date }>('SELECT id, question, created_at FROM research_reports WHERE user_id = $1 ORDER BY created_at DESC LIMIT 200', [u]);
      return res.rows.map((x) => ({ id: x.id, question: x.question, createdAt: x.created_at.toISOString() }));
    }),
    get: (u, id) => db.withUser({ userId: u }, async (tx) => {
      if (!/^[0-9a-f-]{36}$/i.test(id)) return undefined;
      const res = await tx.query<Row>('SELECT id, question, report, sources, failures, model_id, created_at FROM research_reports WHERE user_id = $1 AND id = $2', [u, id]);
      return res.rows[0] ? toReport(res.rows[0]) : undefined;
    }),
    remove: (u, id) => db.withUser({ userId: u }, async (tx) => {
      if (!/^[0-9a-f-]{36}$/i.test(id)) return false;
      const res = await tx.query('DELETE FROM research_reports WHERE user_id = $1 AND id = $2', [u, id]);
      return (res.rowCount ?? 0) > 0;
    }),
  };
}
