/**
 * Task detection, as one status chip next to the page title: whether JARVIS is reading your Slack / email for tasks, when it last did,
 * and whether anything went wrong (a problem always shows on the chip itself). "Scan now" is one click on the chip; the settings
 * (on/off, sources, how often, filters, what was read, start over) open in a panel from it.
 */
import { useEffect, useRef, useState } from 'react';
import type { Api, SlackScanStatus } from '../api.ts';
import { friendlyError } from '../errors.ts';
import { syncChip } from '../task-draft.ts';
import { ConfirmButton } from './ConfirmInline.tsx';
import { Icon } from './Icon.tsx';

const INTERVALS = [5, 10, 15, 30, 60, 120];
const errText = (e: unknown): string => friendlyError(e instanceof Error ? e.message : String(e));
const when = (iso: string): string => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const listOf = (t: string): string[] => t.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);

export function TaskDetection({ api, onScanned, onError }: { api: Api; onScanned: () => void; onError: (m: string) => void }) {
  const [scan, setScan] = useState<SlackScanStatus | null>(null);
  const [scanning, setScanning] = useState(false);
  const [open, setOpen] = useState(false);
  const [showRead, setShowRead] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [extra, setExtra] = useState<string | undefined>();
  const [saved, setSaved] = useState<string | null>(null);
  const [skipText, setSkipText] = useState('');
  const [vipText, setVipText] = useState('');
  const root = useRef<HTMLDivElement>(null);

  const refresh = () => api.slackScanStatus().then(setScan).catch(() => {});
  useEffect(() => { void refresh(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // A scan started elsewhere (the timer) is shown as busy, and the chip catches up when it ends.
  useEffect(() => {
    if (!scan?.running) return;
    const t = setInterval(() => { void refresh(); }, 4000);
    return () => clearInterval(t);
  }, [scan?.running]); // eslint-disable-line react-hooks/exhaustive-deps
  const filtersKey = scan?.filters ? JSON.stringify(scan.filters) : '';
  useEffect(() => {
    if (!scan?.filters) return;
    setSkipText(scan.filters.skipChannels.join(', '));
    setVipText(scan.filters.vipSenders.join(', '));
  }, [filtersKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); root.current?.querySelector<HTMLElement>('.td-status')?.focus(); } };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);

  async function change(patch: Parameters<Api['setSlackScan']>[0], what = 'Saved') {
    try { setScan(await api.setSlackScan(patch)); setSaved(what); setTimeout(() => setSaved(null), 1800); } catch (e) { onError(errText(e)); }
  }

  async function scanNow() {
    if (scanning) return;
    setScanning(true);
    setExtra(undefined);
    try {
      const r = await api.scanSlackNow();
      if (r.accounts === 0) setExtra('No work account is available to scan. Create a Work workspace, connect Slack or Gmail, assign the account to Work, and tick its source here.');
      await refresh();
      setShowRead(true);
      onScanned();
    } catch (e) {
      onError(errText(e));
    } finally {
      setScanning(false);
    }
  }

  const chip = syncChip(scan, scanning, extra);
  const problems = [...(extra ? [extra] : []), ...(scan?.lastRun?.problems ?? [])];
  const busy = scanning || !!scan?.running;
  return (
    <div className="td" ref={root}>
      <div className={`td-chip ${chip.tone}`}>
        <button type="button" className="td-status" aria-haspopup="dialog" aria-expanded={open} title="Task detection settings" onClick={() => setOpen(!open)}>
          <span className="td-dot" aria-hidden="true" /><span>{chip.text}</span>
        </button>
        <button type="button" className="td-scan" disabled={busy || !scan} onClick={() => void scanNow()}>{busy ? 'Scanning…' : 'Scan now'}</button>
      </div>
      {open && (
        <div className="td-pop" role="dialog" aria-label="Task detection">
          <div className="td-pop-head"><h3>Task detection</h3>{saved && <span className="td-saved" role="status">{saved}</span>}<button type="button" className="td-x" aria-label="Close" onClick={() => setOpen(false)}><Icon name="close" size={16} /></button></div>
          {problems.length > 0 && <div className="td-prob" role="alert"><Icon name="alert" size={15} /><span>{problems.join(' ')}</span></div>}
          <p className="muted small td-lede">Reads your <strong>Work</strong> Slack (DMs, group DMs, @mentions) and email, and files what asks you to do something as drafts. Text goes to your Work workspace&rsquo;s AI model with passwords and keys hidden. Nothing happens until you approve a draft.</p>
          <label className="td-row"><span>Scan for tasks</span><input type="checkbox" checked={scan?.enabled ?? false} disabled={!scan} onChange={(e) => void change({ enabled: e.target.checked })} /></label>
          <div className="td-row"><span>Sources</span>
            <label className="small"><input type="checkbox" checked={scan?.sources.slack ?? true} disabled={!scan} onChange={(e) => void change({ sources: { slack: e.target.checked } })} /> Slack</label>
            <label className="small"><input type="checkbox" checked={scan?.sources.gmail ?? false} disabled={!scan} onChange={(e) => void change({ sources: { gmail: e.target.checked } })} /> Gmail</label>
          </div>
          <label className="td-row"><span>Every</span>
            <select value={scan?.everyMinutes ?? 15} disabled={!scan} aria-label="Minutes between scans" onChange={(e) => void change({ everyMinutes: Number(e.target.value) })}>
              {[...new Set([...INTERVALS, scan?.everyMinutes ?? 15])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{m} min</option>)}
            </select>
          </label>
          {scan?.lastRun && <div className="td-row"><span>Last scan</span><span className="muted small">{when(scan.lastRun.at)} · read {scan.lastRun.messages} · {scan.lastRun.drafts} new draft{scan.lastRun.drafts === 1 ? '' : 's'}</span></div>}
          <div className="td-links">
            {(scan?.lastRun?.seen?.length ?? 0) > 0 && <button type="button" className="link small" aria-expanded={showRead} onClick={() => setShowRead(!showRead)}>{showRead ? 'Hide what was read' : 'What was read'}</button>}
            <button type="button" className="link small" aria-expanded={showFilters} onClick={() => setShowFilters(!showFilters)}>{showFilters ? 'Hide filters' : 'Filters…'}</button>
            <ConfirmButton className="link small" disabled={scanning} title="Forget where the last scan stopped, so the next scan reads the last four days again" ariaLabel="Start the scan over" tone="primary" confirmLabel="Start over" message="Start over? The next scan reads the last four days again. Drafts and tasks you already have are kept and not duplicated." onConfirm={() => void (async () => { try { await api.resetScan(); await refresh(); setSaved('Reset: the next scan reads the last four days'); setTimeout(() => setSaved(null), 2500); } catch (e) { onError(errText(e)); } })()}>Start over</ConfirmButton>
          </div>
          {showFilters && (
            <div className="td-filters">
              <label className="stack">Channels or conversations to skip <span className="muted small">(commas; a message that @mentions you is still read)</span>
                <input value={skipText} disabled={!scan} placeholder="random, memes, standup-notes" onChange={(e) => setSkipText(e.target.value)} onBlur={() => void change({ filters: { skipChannels: listOf(skipText) } })} />
              </label>
              <label className="stack">VIP people <span className="muted small">(name or email; what they ask is ranked at least urgent)</span>
                <input value={vipText} disabled={!scan} placeholder="priya, ceo@company.com" onChange={(e) => setVipText(e.target.value)} onBlur={() => void change({ filters: { vipSenders: listOf(vipText) } })} />
              </label>
              <fieldset className="quiet-days"><legend>Quiet days <span className="muted small">(no scanning; the next scan catches up)</span></legend>
                {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => {
                  const on = scan?.filters?.quietDays.includes(i) ?? false;
                  return <label key={d} className="small"><input type="checkbox" checked={on} disabled={!scan} onChange={() => void change({ filters: { quietDays: on ? (scan?.filters?.quietDays ?? []).filter((x) => x !== i) : [...(scan?.filters?.quietDays ?? []), i] } })} /> {d}</label>;
                })}
              </fieldset>
            </div>
          )}
          {showRead && scan?.lastRun?.seen && (
            <ul className="td-read" aria-label="Messages read in the last scan">
              {scan.lastRun.seen.map((m, i) => (
                <li key={i}>
                  <span className={`badge ${m.outcome === 'draft' ? 'ready' : m.outcome === 'already a task' ? 'working' : 'discarded'}`}>{m.outcome === 'draft' ? 'Draft made' : m.outcome === 'already a task' ? 'Already a task' : m.outcome === 'skipped' ? 'Skipped (muted)' : 'Not a task'}</span>
                  <span className="small">{m.from} <span className="muted">in {m.where}</span>: {m.text}{m.title && <strong> → {m.title}</strong>}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
