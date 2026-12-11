/**
 * Drafts to review: what JARVIS found in your messages, to approve in one click, edit first, mark already done, or reject. Each row says
 * who it came from and where. Only a few show at first so drafts never bury your own tasks; "Show N more" opens the rest.
 */
import { useState, type ReactNode } from 'react';
import type { TaskItem } from '../api.ts';
import { draftLine, draftSource } from '../task-draft.ts';
import { CategoryBadge } from './TaskRow.tsx';
import { TaskMenu } from './TaskMenu.tsx';

/** Drafts show three at first, and three more each time "Show more" is pressed. */
export const DRAFTS_SHOWN = 3;

/** "today 4:19 pm", "yesterday 9:05 am", "Tue 24 Nov, 4:19 pm": a time in the owner's own time zone (never UTC). */
export function whenLabel(d: Date | undefined, now: Date): string {
  if (!d) return '';
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86_400_000);
  if (diff === 0) return `today ${time}`;
  if (diff === 1) return `yesterday ${time}`;
  return `${d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}, ${time}`;
}

export function DraftsInbox({ drafts, now, editing, editor, onApprove, onEdit, onAlreadyDone, onReject }: {
  drafts: TaskItem[]; now: Date; editing: string | null; editor: (t: TaskItem) => ReactNode;
  onApprove: (t: TaskItem) => void; onEdit: (t: TaskItem) => void; onAlreadyDone: (t: TaskItem) => void; onReject: (t: TaskItem) => void;
}) {
  const [limit, setLimit] = useState(DRAFTS_SHOWN);
  const [message, setMessage] = useState<string | null>(null);
  const blockers = drafts.filter((t) => t.category === 'blocker').length;
  const urgent = drafts.filter((t) => t.category === 'urgent').length;
  const visible = drafts.slice(0, limit);
  const left = drafts.length - visible.length;
  // A draft being edited stays on screen even when it is past the cap.
  const edited = editing && !visible.some((t) => t.id === editing) ? drafts.find((t) => t.id === editing) : undefined;
  const rows = edited ? [...visible, edited] : visible;
  return (
    <section aria-label="Drafts to review">
      <div className="dr-head">
        <h2>Drafts to review ({drafts.length})</h2>
        <span className="muted small" title="Drafts only count once you approve them">{blockers > 0 && <strong>{blockers} blocker{blockers === 1 ? '' : 's'}</strong>}{blockers > 0 && urgent > 0 && ' · '}{urgent > 0 && <strong>{urgent} urgent</strong>}</span>
      </div>
      <ul className="dr-list">
        {rows.map((t) => {
          const src = draftSource(t);
          const sent = whenLabel(src.at, now);
          const meta = [sent ? `sent ${sent}` : t.createdAt ? `found ${whenLabel(new Date(t.createdAt), now)}` : ''].filter(Boolean);
          return (
            <li key={t.id} className="dr-row">
              <div className="dr-main">
                <div className="dr-title"><CategoryBadge category={t.category} /><span title={t.title}>{t.title}</span></div>
                <div className="dr-meta">
                  {src.app && <span className={`dr-src ${src.app.toLowerCase()}`}>{src.app}</span>}
                  {draftLine(src) && <span className="dr-who">{draftLine(src)}</span>}
                  {meta.map((m) => <span key={m}>{m}</span>)}
                  {t.dueAt && <span>Due {new Date(t.dueAt).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span>}
                  {t.notes && <button type="button" className="link small" aria-expanded={message === t.id} onClick={() => setMessage(message === t.id ? null : t.id)}>{message === t.id ? 'Hide message' : 'Show message'}</button>}
                </div>
              </div>
              <div className="dr-actions">
                {editing !== t.id && <button type="button" className="primary small" onClick={() => onApprove(t)}>Approve</button>}
                {editing !== t.id && <button type="button" className="ghost small" onClick={() => onEdit(t)}>Edit…</button>}
                <TaskMenu label={`More for ${t.title}`} items={[
                  { label: 'Already done', icon: 'check', onClick: () => onAlreadyDone(t) },
                  { label: 'Reject (do not suggest again)', icon: 'slash', danger: true, onClick: () => onReject(t) },
                ]} />
              </div>
              {message === t.id && t.notes && <pre className="tail dr-full">{t.notes}</pre>}
              {editing === t.id && <div className="dr-edit">{editor(t)}</div>}
            </li>
          );
        })}
      </ul>
      {drafts.length > DRAFTS_SHOWN && (
        <div className="dr-more-row">
          {left > 0 && <button type="button" className="dr-more" onClick={() => setLimit(limit + DRAFTS_SHOWN)}>Show {Math.min(left, DRAFTS_SHOWN)} more draft{Math.min(left, DRAFTS_SHOWN) === 1 ? '' : 's'}{left > DRAFTS_SHOWN ? ` (${left} left)` : ''}</button>}
          {limit > DRAFTS_SHOWN && <button type="button" className="dr-more quiet" onClick={() => setLimit(DRAFTS_SHOWN)}>Show fewer</button>}
        </div>
      )}
    </section>
  );
}
