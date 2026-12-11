/**
 * Everything that has been finished, newest first, grouped by day. Each row says what, when and HOW (with an icon and words), links to the
 * pull request or note when there is one, and can be reopened. A task built by JARVIS and one ticked by hand no longer look the same.
 */
import { useState } from 'react';
import type { TaskItem } from '../api.ts';
import { HOW, groupCompleted, howOf } from '../task-completion.ts';
import { ConfirmInline } from './ConfirmInline.tsx';
import { Icon } from './Icon.tsx';
import { TaskMenu } from './TaskMenu.tsx';

const SHOWN = 5;
const clock = (iso: string): string => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const prNumber = (url: string): string | undefined => /\/pull\/(\d+)/.exec(url)?.[1];

export function CompletedList({ tasks, now, onReopen, onDelete }: { tasks: TaskItem[]; now: Date; onReopen: (t: TaskItem) => void; onDelete: (t: TaskItem) => void }) {
  const [all, setAll] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);
  const groups = groupCompleted(tasks, now);
  let budget = all ? Number.POSITIVE_INFINITY : SHOWN;
  const shown = groups.map((g) => { const take = g.tasks.slice(0, Math.max(0, budget)); budget -= take.length; return { label: g.label, tasks: take }; }).filter((g) => g.tasks.length > 0);
  return (
    <section className="tk-done" aria-label="Done">
      <h2>Done <span className="tk-done-count">{tasks.length}</span></h2>
      {tasks.length === 0 ? <p className="muted small">Nothing finished yet. Finished tasks land here.</p> : (
        <>
          {shown.map((g) => (
            <div key={g.label}>
              <div className="tk-done-day">{g.label}</div>
              <ul className="tk-done-list">
                {g.tasks.map((t) => {
                  const how = HOW[howOf(t)];
                  const pr = t.completedLink ? prNumber(t.completedLink) : undefined;
                  return (
                    <li key={t.id} className="tk-done-row">
                      <span className="tk-done-mark" aria-hidden="true"><Icon name="check" size={14} /></span>
                      <span className="tk-done-body">
                        <span className="tk-done-title" title={t.title}>{t.title}</span>
                        <span className="tk-done-meta">
                          <span className="tk-how-tag"><Icon name={how.icon} size={13} /> {how.label}</span>
                          {t.completedAt && <span>{clock(t.completedAt)}</span>}
                          {t.completedLink && <a href={t.completedLink} target="_blank" rel="noreferrer noopener">{pr ? `PR #${pr}` : 'Link'} <Icon name="external" size={12} /></a>}
                          {t.completedNote && <em title={t.completedNote}>{t.completedNote}</em>}
                        </span>
                      </span>
                      <span className="tk-done-actions">
                        <button type="button" className="ghost small" onClick={() => onReopen(t)}><Icon name="undo" size={14} /> Reopen</button>
                        <TaskMenu label={`More for ${t.title}`} items={[{ label: 'Delete', icon: 'alert', danger: true, onClick: () => setAsking(t.id) }]} />
                      </span>
                      {asking === t.id && <div className="tk-done-confirm"><ConfirmInline label={`Delete ${t.title}`} message="Delete this task for good? It cannot be brought back." confirmLabel="Delete" onCancel={() => setAsking(null)} onConfirm={() => { setAsking(null); onDelete(t); }} /></div>}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
          {tasks.length > SHOWN && <button type="button" className="link small" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${tasks.length}`}</button>}
        </>
      )}
    </section>
  );
}
