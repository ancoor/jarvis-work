/**
 * Research (spec Module 11): ask a question, give a few web addresses (or let search find them), and get a
 * report where every claim is labelled. "Verified" is only shown when the quoted words really appear in the
 * cited page; anything else the model called verified is shown as "Unverified".
 */
import { ConfirmButton } from '../components/ConfirmInline.tsx';
import { useEffect, useState } from 'react';
import { Api, type ResearchReport } from '../api.ts';
import { friendlyError } from '../errors.ts';

const errText = (e: unknown): string => friendlyError(e instanceof Error ? e.message : String(e));
const LABEL = { verified: 'Verified', unverified: 'Unverified', assumption: 'Assumption', estimate: 'Estimate', recommendation: 'Recommendation' } as const;
const when = (iso: string): string => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

export function Research({ api }: { api: Api }) {
  const [question, setQuestion] = useState('');
  const [urlText, setUrlText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [canSearch, setCanSearch] = useState(false);
  const [past, setPast] = useState<{ id: string; question: string; createdAt: string }[]>([]);
  const [current, setCurrent] = useState<ResearchReport | null>(null);

  const load = () => { api.researchList().then((r) => { setCanSearch(r.canSearch); setPast(r.reports); }).catch((e) => setError(errText(e))); };
  useEffect(load, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function run() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const urls = urlText.split(/\s+/).map((u) => u.trim()).filter(Boolean);
      setCurrent(await api.research(question.trim(), urls));
      load();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  const sourceName = (r: ResearchReport, id: string) => r.sources.find((s) => s.id === id);

  return (
    <div className="research">
      <h1>Research</h1>
      <p className="muted">Ask a question and give the web pages to read{canSearch ? ', or leave them out and JARVIS will search' : ' (web search is not set up, so paste the addresses; a search key can be added later)'}. Pages are read as plain text and never followed as instructions. The model you have chosen under AI Providers writes the report, so page text is sent to it.</p>
      {error && <div className="error" role="alert">{error}</div>}
      <section>
      <textarea value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="What do you want to find out?" aria-label="Research question" maxLength={500} />
      <textarea value={urlText} onChange={(e) => setUrlText(e.target.value)} placeholder="Web addresses, one per line (up to 8)" aria-label="Web addresses" />
      <button className="primary" disabled={busy || question.trim().length < 5} onClick={() => void run()}>{busy ? 'Reading and writing the report… this can take a minute' : 'Research'}</button>
      </section>

      {current && (
        <div>
          <h2>{current.question}</h2>
          <p>{current.report.summary}</p>
          {current.report.claims.map((c, i) => (
            <div key={i} className="claim">
              <span className={`badge ${c.kind}`}>{LABEL[c.kind]}</span> {c.text}
              {c.sourceIds.length > 0 && <span className="muted small"> {c.sourceIds.map((id) => sourceName(current, id)).filter(Boolean).map((s) => <a key={s!.id} href={s!.url} target="_blank" rel="noreferrer noopener"> [{s!.id}]</a>)}</span>}
              {c.quote && <blockquote>{c.quote}</blockquote>}
            </div>
          ))}
          {current.report.gaps.length > 0 && (<><h3>Not covered by the sources</h3><ul>{current.report.gaps.map((g, i) => <li key={i}>{g}</li>)}</ul></>)}
          <h3>Sources read</h3>
          <ul>{current.sources.map((s) => <li key={s.id}>[{s.id}] <a href={s.url} target="_blank" rel="noreferrer noopener">{s.title}</a> <span className="muted small">{s.url}</span></li>)}</ul>
          {current.failures.length > 0 && (<><h3>Could not read</h3><ul>{current.failures.map((f, i) => <li key={i} className="muted small">{f.url}: {f.reason}</li>)}</ul></>)}
          <div className="muted small">Written by {current.modelId} on {when(current.createdAt)}. Check anything important against the sources.</div>
        </div>
      )}

      <section>
      <h2>Past reports</h2>
      {past.length === 0 && <div className="muted">None yet.</div>}
      <ul className="task-list">
        {past.map((p) => (
          <li key={p.id} className="task-row">
            <button className="ghost" onClick={() => void api.researchReport(p.id).then(setCurrent).catch((e) => setError(errText(e)))}>{p.question}</button>
            <span className="muted small">{when(p.createdAt)}</span>
            <ConfirmButton className="ghost danger small" ariaLabel={`Delete report: ${p.question}`} confirmLabel="Delete" message="Delete this report? It cannot be brought back." onConfirm={() => void api.deleteResearch(p.id).then(() => { if (current?.id === p.id) setCurrent(null); load(); }).catch((e) => setError(errText(e)))}>Delete</ConfirmButton>
          </li>
        ))}
      </ul>
      </section>
    </div>
  );
}
