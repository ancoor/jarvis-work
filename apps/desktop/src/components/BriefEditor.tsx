/**
 * The brief a coding agent gets, as ONE structured field. The headings (## Goal, ## Requirements...) are plain text in the box, so the
 * owner edits one thing; underneath, a score out of 100 says how complete the brief is as they type, and "Restructure" has a model rewrite
 * what they wrote into the headings without adding anything. The stored format is unchanged: the text converts to and from the boxes.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Api } from '../api.ts';
import { briefProblem, briefToWire, type BriefSections } from '../brief.ts';
import { BAND_LABEL, scoreBrief, type Band } from '../brief-score.ts';
import { friendlyError } from '../errors.ts';
import { BRIEF_HEADINGS, BRIEF_TEMPLATE, briefToText, missingHeadings, textToBrief, withHeading } from '../brief-text.ts';
import { Icon, type IconName } from './Icon.tsx';
import { ScreenshotStrip, type ScreenshotState } from './Screenshots.tsx';

const BAND_ICON: Record<Band, IconName> = { empty: 'info', needs_work: 'alert', okay: 'clock', strong: 'check', excellent: 'sparkle' };
const MIN_RESTRUCTURE = 20;
const PLACEHOLDER = '## Goal\nOne or two sentences: what is true when this is done.\n\n## Requirements\n- one specific thing per line\n\n## Acceptance criteria\n- how you will know it works';
const sameBrief = (a: BriefSections, b: BriefSections): boolean => BRIEF_HEADINGS.every(({ key }) => a[key].trim() === b[key].trim());

export function BriefEditor({ api, value, onChange, shots, grill, onGrill, intro, showGrill = true }: {
  api: Api; value: BriefSections; onChange: (b: BriefSections) => void; shots: ScreenshotState;
  grill?: boolean; onGrill?: (v: boolean) => void; intro?: string; showGrill?: boolean;
}) {
  const [text, setText] = useState(() => briefToText(value));
  const [details, setDetails] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [work, setWork] = useState<'idle' | 'working'>('idle');
  const [failed, setFailed] = useState<string | null>(null);
  /** What the text was before the last restructure, so Undo is exact; cleared as soon as the owner edits. */
  const [undo, setUndo] = useState<{ text: string; before: number | null; after: number | null; questions: number } | null>(null);
  const [rtk, setRtk] = useState<{ enabled: boolean } | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const [said, setSaid] = useState('');

  // A different brief handed in from outside (another task opened) replaces the text; the owner's own typing never does.
  useEffect(() => {
    if (!sameBrief(textToBrief(text), value)) { setText(briefToText(value)); setUndo(null); setFailed(null); }
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setPreview(null); setPreviewError(null); }, [text]);
  useEffect(() => { api.rtkStatus().then(setRtk).catch(() => setRtk(null)); }, [api]);

  // The field is as tall as what is written in it (never a big empty box), up to a limit, then it scrolls.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 150), 560)}px`;
  }, [text]);

  const brief = useMemo(() => textToBrief(text), [text]);
  const score = useMemo(() => scoreBrief(brief, { screenshots: shots.shots.length }), [brief, shots.shots.length]);
  const problem = briefProblem(brief);

  const edit = (next: string, keepUndo = false) => {
    setText(next);
    if (!keepUndo) setUndo(null);
    setFailed(null);
    onChange(textToBrief(next));
  };

  // The score is announced to screen readers only when the band changes, and only after typing has paused.
  const lastBand = useRef<Band>(score.band);
  useEffect(() => {
    if (score.band === lastBand.current) return;
    const t = setTimeout(() => { lastBand.current = score.band; setSaid(score.score === null ? '' : `Completeness ${score.score} of 100: ${BAND_LABEL[score.band]}. ${score.summary}`); }, 1500);
    return () => clearTimeout(t);
  }, [score.band, score.score, score.summary]);

  const focusAt = (pos: number) => requestAnimationFrame(() => { box.current?.focus(); box.current?.setSelectionRange(pos, pos); });

  function insertTemplate() {
    if (!text.trim()) { edit(BRIEF_TEMPLATE); focusAt('## Goal\n'.length); return; }
    let t = text;
    let cursor = text.length;
    for (const { key } of BRIEF_HEADINGS.filter((h) => h.key !== 'extra' && missingHeadings(t).includes(h.heading))) { const r = withHeading(t, key); t = r.text; cursor = r.cursor; }
    edit(t);
    focusAt(cursor);
  }

  function addSection(key: Parameters<typeof withHeading>[1]) {
    const r = withHeading(text, key);
    edit(r.text);
    focusAt(r.cursor);
  }

  async function restructure() {
    if (work === 'working' || text.trim().length < MIN_RESTRUCTURE) return;
    const snapshot = { text, before: score.score };
    setWork('working');
    setFailed(null);
    try {
      const out = (await api.restructureBrief(text)).text;
      const after = scoreBrief(textToBrief(out), { screenshots: shots.shots.length }).score;
      const questions = (out.match(/^\s*[-*]\s*\[ \]/gm) ?? []).length;
      edit(out, true);
      setUndo({ text: snapshot.text, before: snapshot.before, after, questions });
    } catch (e) {
      setFailed(friendlyError(e instanceof Error ? e.message : String(e)));
    } finally {
      setWork('idle');
    }
  }

  async function show() {
    setPreviewError(null);
    try { setPreview((await api.briefPreview(briefToWire(brief))).text); }
    catch (e) { setPreview(null); setPreviewError(friendlyError(e instanceof Error ? e.message : String(e))); }
  }

  const tooShort = text.trim().length < MIN_RESTRUCTURE;
  const missing = score.criteria.filter((c) => !c.done).sort((a, b) => (b.max - b.points) - (a.max - a.points));
  const done = score.criteria.filter((c) => c.done);
  const delta = undo && undo.before !== null && undo.after !== null ? undo.after - undo.before : null;

  return (
    <div className="pb-panel" onPaste={shots.onPaste}>
      {intro && <div className="muted small">{intro}</div>}
      <div className="pb-head">
        <span className="pb-title" id="pb-label">Brief <span className="muted small">(how complete it is, not how good)</span></span>
        {rtk && (
          <span className={`pb-rtk${rtk.enabled ? ' on' : ''}`} title={rtk.enabled ? 'Shortens what the agent reads from commands (tests, git, installs) so a build uses fewer tokens. It does not change what the agent does.' : 'The token saver (RTK) is not installed, so builds read command output in full.'}>
            <Icon name="bolt" size={13} /> Token saver {rtk.enabled ? 'on' : 'off'}
          </span>
        )}
      </div>
      <div className={`pb-editor${work === 'working' ? ' pb-busy' : ''}`}>
        <div className="pb-bar">
          <button type="button" className="ghost small" disabled={missingHeadings(text).filter((h) => h !== 'More details').length === 0} onClick={insertTemplate} title="Add the headings a good brief has">Template</button>
          <span className="pb-bar-end">
            {undo && <button type="button" className="ghost small" onClick={() => { edit(undo.text); }} title="Put back exactly what you wrote"><Icon name="undo" size={14} /> Undo restructure</button>}
            <button type="button" className="primary small pb-restructure" disabled={tooShort || work === 'working'} aria-busy={work === 'working'} onClick={() => void restructure()}
              title={tooShort ? 'Write a few lines first' : 'Rewrites what you wrote into clear sections. Adds nothing you did not say.'}>
              {work === 'working' ? <span className="tk-spin"><Icon name="refresh" size={14} /></span> : <Icon name="sparkle" size={14} />} {work === 'working' ? 'Restructuring…' : 'Restructure with AI'}
            </button>
          </span>
        </div>
        {work === 'working' && <div className="pb-shimmer" aria-hidden="true" />}
        {failed && <div className="pb-error" role="alert"><Icon name="alert" size={14} /> <span>Couldn't restructure. {failed}</span> <button type="button" className="ghost small" onClick={() => void restructure()}>Try again</button></div>}
        <textarea ref={box} className="pb-text" value={text} readOnly={work === 'working'} rows={6} placeholder={PLACEHOLDER} aria-labelledby="pb-label" aria-describedby="pb-summary" maxLength={8000} spellCheck onChange={(e) => edit(e.target.value)} />
        <div className="pb-score" role="group" aria-label="Brief completeness">
          <div className="pb-score-row">
            <span className={`pb-band pb-band-${score.band}`}>
              <Icon name={BAND_ICON[score.band]} size={14} />
              {score.score === null ? <span>—</span> : <b className="pb-num">{score.score}<span className="pb-of">/100</span></b>}
              <span>{score.label}</span>
            </span>
            {undo && delta !== null && <span className="pb-delta" title="The score before and after Restructure">{undo.before} → {undo.after} <b>{delta >= 0 ? '+' : ''}{delta}</b></span>}
            <span className={`pb-meter pb-meter-${score.band}`} aria-hidden="true"><i style={{ width: `${score.score ?? 0}%` }} /><u style={{ left: '40%' }} /><u style={{ left: '70%' }} /><u style={{ left: '90%' }} /></span>
            <button type="button" className="ghost small" aria-expanded={details} aria-controls="pb-details" onClick={() => setDetails(!details)}>{details ? 'Hide details' : 'Details'}</button>
          </div>
          <div id="pb-summary" className="pb-summary muted small">{score.score === null ? score.summary : `Biggest gain: ${score.summary}`}</div>
          {details && (
            <ul id="pb-details" className="pb-list">
              {missing.map((c) => (
                <li key={c.id} className="pb-crit">
                  <span className="pb-crit-ico" aria-hidden="true"><Icon name="plus" size={13} /></span>
                  <span className="pb-crit-body"><span className="pb-crit-title"><b>{c.name}</b><span className="pb-pts">+{c.max - c.points}</span></span><span className="muted small">{c.hint}</span></span>
                  {c.section && <button type="button" className="ghost small" aria-label={`Add ${c.name.toLowerCase()}, plus ${c.max - c.points} points`} onClick={() => addSection(c.section!)}>Add section</button>}
                </li>
              ))}
              {done.length > 0 && <li className="pb-done muted small"><Icon name="check" size={13} /> Done: {done.map((c) => c.name).join(', ')}</li>}
            </ul>
          )}
        </div>
        {undo && !failed && (
          <div className="pb-result" role="status">
            <Icon name="check" size={14} /> Restructured{delta !== null ? `. ${undo.before} → ${undo.after} (${delta >= 0 ? '+' : ''}${delta})` : '.'}
            {undo.questions > 0 && <span> {undo.questions} open question{undo.questions === 1 ? '' : 's'} for you: answer the unticked lines, or delete them.</span>}
          </div>
        )}
        <div className="pb-note muted small">May quote messages from other people. Read it before you send it.</div>
        <div className="pb-live" aria-live="polite" role="status">{said}</div>
      </div>
      <ScreenshotStrip state={shots} />
      {showGrill && onGrill && (
        <label className="grill-opt">
          <input type="checkbox" checked={grill ?? true} onChange={(e) => onGrill(e.target.checked)} />
          <span><strong>Ask me questions first</strong> <span className="muted small">The agent reads the code and asks its open questions in rounds before it changes anything.</span></span>
        </label>
      )}
      <div className="row-end" style={{ justifyContent: 'flex-start', gap: 8 }}>
        <button type="button" className="ghost small" disabled={!!problem} onClick={() => void show()}>Show the exact prompt</button>
        {problem && <span className="muted small">{problem}</span>}
      </div>
      {previewError && <div className="error small" role="alert">{previewError}</div>}
      {preview && <pre className="tail brief-preview" aria-label="The prompt the agent will get">{preview}</pre>}
    </div>
  );
}
