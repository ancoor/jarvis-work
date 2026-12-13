/**
 * One task, drawn the same way on Today and on the Tasks screen: a checkbox to finish it, the title, a flag for blockers and urgent
 * ones, and a chip that says when it is due (overdue, today, tomorrow, later) in words and an icon, not colour alone. `compact` is
 * Today's quiet version; the Tasks screen adds its own actions and panels around the same row.
 */
import type { ReactNode } from 'react';
import type { TaskItem } from '../api.ts';
import { dueChip, type DueChipData } from '../task-view.ts';
import { Icon, type IconName } from './Icon.tsx';
import { TaskCheck } from './TaskCheck.tsx';
import { TaskStage } from './TaskStage.tsx';
import { buildStage, type StageInfo } from '../task-completion.ts';

const CHIP_ICON: Record<DueChipData['kind'], IconName> = { overdue: 'alert', today: 'clock', tomorrow: 'today', later: 'today' };

export function DueChip({ chip }: { chip: DueChipData }) {
  return <span className={`due-chip k-${chip.kind}`} title={chip.full}><Icon name={CHIP_ICON[chip.kind]} size={14} /> {chip.label}</span>;
}

export function CategoryBadge({ category }: { category: TaskItem['category'] }) {
  if (category === 'blocker') return <span className="cat-badge blocker" title="Someone is waiting on you"><Icon name="flag" size={12} /> Blocker</span>;
  if (category === 'urgent') return <span className="cat-badge urgent" title="Near a deadline or marked urgent"><Icon name="bolt" size={12} /> Urgent</span>;
  return null;
}

export function TaskRow({ task, now, onToggle, compact = false, draft = false, leaving = false, stage, repoName, actions, children }: {
  task: TaskItem; now: Date; onToggle: (t: TaskItem) => void; compact?: boolean; /** A suggestion nobody has approved yet: no checkbox, a Draft tag, and where it came from. */ draft?: boolean; /** Ticked off: the row is sliding away. */ leaving?: boolean; /** Where it is in being built, when it was sent to the coding agents. */ stage?: StageInfo | undefined; repoName?: string | undefined; actions?: ReactNode; children?: ReactNode;
}) {
  const chip = dueChip(task, now);
  const done = task.status === 'done';
  // A task that was sent to be built shows where it is in that, never a bare id.
  const info = !draft && !done ? stage ?? buildStage(task.devTaskId, undefined) : undefined;
  const cues: ReactNode[] = [];
  if (task.recurrence !== 'none') cues.push(<span key="r" className="trow-cue" title={`Repeats ${task.recurrence}`}><Icon name="repeat" size={12} /> Repeats {task.recurrence}</span>);
  if (!compact || draft) {
    if (repoName && !compact) cues.push(<span key="p" className="trow-cue">Repo {repoName}</span>);
    if (task.sourceRef?.startsWith('slack:')) cues.push(<span key="s" className="trow-cue">From Slack</span>);
    if (task.sourceRef?.startsWith('gmail:')) cues.push(<span key="g" className="trow-cue">From email</span>);
  }
  return (
    <li onKeyDown={(e) => { if ((e.key === 'e' || e.key === 'E') && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && !draft && !done && (e.target as HTMLElement).tagName === 'BUTTON') { e.preventDefault(); onToggle(task); } }} className={`trow${compact ? ' compact' : ''}${info?.needsOwner ? ` needs-owner stage-${info.stage}` : ''}${draft ? ' draft' : ''}${leaving ? ' leaving' : ''}${chip?.kind === 'overdue' ? ' overdue' : ''}${done ? ' done' : ''}`}>
      {draft ? <span className="trow-check" aria-hidden="true"><span className="trow-draft-mark" /></span> : <TaskCheck title={task.title} done={done} leaving={leaving} onToggle={() => onToggle(task)} />}
      <div className="trow-body">
        <div className="trow-line">
          {draft && <span className="draft-tag">Draft</span>}
          <CategoryBadge category={task.category} />
          {task.priority === 'high' && !task.category && <b className="trow-high" title="High priority" aria-label="High priority">!</b>}
          <span className="trow-title" title={task.title}>{task.title}</span>
        </div>
        {info && <TaskStage info={info} />}
        {cues.length > 0 && <div className="trow-meta">{cues}</div>}
      </div>
      <div className="trow-side">
        {chip && <DueChip chip={chip} />}
        {actions && <span className="trow-actions">{actions}</span>}
      </div>
      {children && <div className="trow-extra">{children}</div>}
    </li>
  );
}
