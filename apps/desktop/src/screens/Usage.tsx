/**
 * Usage (P8-09): what the AI providers cost, how often they fail, and whether the spending limits are close.
 * Read-only: headline numbers first, then requests per day and the breakdown by model.
 */
import { useEffect, useState } from 'react';
import { Api, ApiError, type ProviderUsage } from '../api.ts';
import { providerName } from './Providers.tsx';

const usd = (n: number): string => (n === 0 ? 'Free' : `$${n < 1 ? n.toFixed(4) : n.toFixed(2)}`);
const dollars = (n: number): string => `$${n.toFixed(2)}`;
const num = (n: number): string => n.toLocaleString('en-US');
const dayLabel = (iso: string): string => { const d = new Date(`${iso}T00:00:00`); return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); };

/** One number that matters, with its limit as a bar when there is one. */
function Tile({ label, value, sub, pct }: { label: string; value: string; sub?: string; pct?: number | undefined }) {
  const hot = pct !== undefined && pct >= 90;
  return (
    <div className={`us-tile${hot ? ' hot' : ''}`}>
      <span className="us-label">{label}</span>
      <span className="us-value">{value}</span>
      {sub && <span className="us-sub">{sub}</span>}
      {pct !== undefined && <div className="meter" role="progressbar" aria-label={`${label} against its limit`} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><div className="meter-fill" style={{ width: `${pct}%`, background: hot ? 'var(--danger, #c0392b)' : undefined }} /></div>}
    </div>
  );
}

const pctOf = (spent: number, limit?: number): number | undefined => (limit ? Math.min(100, Math.round((spent / limit) * 100)) : undefined);

export function Usage({ api }: { api: Api }) {
  const [days, setDays] = useState(30);
  const [data, setData] = useState<ProviderUsage | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    api.providerUsage(days).then(setData).catch((e) => setError(e instanceof ApiError || e instanceof Error ? e.message : String(e)));
  }, [api, days]);

  return (
    <div className="usage">
      <h1>Usage</h1>
      <p className="muted">What your AI providers have cost and how reliably they answered. Free and local models show as $0.</p>
      {error && <div className="error" role="alert">{error}</div>}
      <label className="small">Period{' '}
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period">
          <option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option>
        </select>
      </label>
      {data && (
        <>
          <div className="us-tiles">
            <Tile label="Today" value={dollars(data.limits.todaySpentUsd)} sub={data.limits.maxDailyUsd ? `of ${usd(data.limits.maxDailyUsd)} daily limit · ${pctOf(data.limits.todaySpentUsd, data.limits.maxDailyUsd)}% used` : 'no daily limit set'} pct={pctOf(data.limits.todaySpentUsd, data.limits.maxDailyUsd)} />
            <Tile label="This month" value={dollars(data.limits.monthSpentUsd)} sub={data.limits.maxMonthlyUsd ? `of ${usd(data.limits.maxMonthlyUsd)} monthly limit · ${pctOf(data.limits.monthSpentUsd, data.limits.maxMonthlyUsd)}% used` : 'no monthly limit set'} pct={pctOf(data.limits.monthSpentUsd, data.limits.maxMonthlyUsd)} />
            <Tile label="Requests" value={num(data.totals.requests)} sub={`in the last ${days} days`} />
            <Tile label="Failed" value={num(data.totals.errors)} sub={data.totals.requests > 0 ? `${((data.totals.errors / data.totals.requests) * 100).toFixed(1)}% of requests` : 'nothing yet'} />
          </div>
          {data.totals.unpriced > 0 && <p className="muted small">{num(data.totals.unpriced)} requests had no price set, so their cost is not counted.</p>}

          <section>
            <h2>Requests per day</h2>
            {data.perDay.length === 0 ? <div className="muted">No requests in this period.</div> : data.perDay.length < 7 ? (
              <p>{num(data.totals.requests)} requests over {data.perDay.length} day{data.perDay.length === 1 ? '' : 's'}. Busiest: {(() => { const b = data.perDay.reduce((x, y) => (y.requests > x.requests ? y : x)); return `${dayLabel(b.day)} with ${num(b.requests)}`; })()}.</p>
            ) : (
              <div className="us-bars" role="img" aria-label={`Requests per day, ${data.perDay.length} days`}>
                {(() => {
                  const days_ = data.perDay.slice().reverse();
                  const max = Math.max(1, ...days_.map((d) => d.requests));
                  return days_.map((d) => (
                    <div key={d.day} className="us-bar" title={`${dayLabel(d.day)}: ${num(d.requests)} requests, ${usd(d.costUsd)}`}>
                      <span className="us-bar-fill" style={{ height: `${Math.max(4, Math.round((d.requests / max) * 100))}%` }} />
                      <span className="us-bar-n">{num(d.requests)}</span><span className="us-bar-day">{dayLabel(d.day)}</span>
                    </div>
                  ));
                })()}
              </div>
            )}
          </section>

          <section>
            <h2>By model</h2>
            {data.rows.length === 0 && <div className="muted">No requests in this period.</div>}
            {data.rows.length > 0 && (
              <div className="table-scroll"><table className="usage-table">
                <thead><tr><th>Provider</th><th>Model</th><th>Requests</th><th>Failed</th><th>Tokens in/out</th><th>Avg time</th><th>Cost</th></tr></thead>
                <tbody>
                  {data.rows.map((r) => (
                    <tr key={`${r.providerId}/${r.modelId}`}>
                      <td>{r.providerId ? providerName(r.providerId) : 'none'}</td><td>{r.modelId ?? '-'}</td><td>{num(r.requests)}</td>
                      <td>{r.errors > 0 ? <strong>{num(r.errors)}</strong> : 0}</td>
                      <td>{num(r.inputTokens)} / {num(r.outputTokens)}</td><td>{(r.avgLatencyMs / 1000).toFixed(1)} s</td><td>{usd(r.costUsd)}</td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
