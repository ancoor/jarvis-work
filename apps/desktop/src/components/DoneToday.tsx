/**
 * Today's "Done" section: what was finished on the chosen day, each with one Reopen (Restore date for a repeating task) and a "..." menu
 * with Delete. It is the one place to take a finished task back once the toast's Undo has gone. Collapsed by default on today; the
 * button says how many. Closing a task for good (Delete) asks first, in place.
 */
import { forwardRef, useState } from 'react';
import { doneMeta, reopenLabel, type DoneEntry } from '../today-done.ts';
import { ConfirmInline } from './ConfirmInline.tsx';
import { Icon } from './Icon.tsx';
import { TaskMenu } from './TaskMenu.tsx';

/** Rows shown on today before "See all done"; a past day shows all of its rows. */
export const DONE_SHOWN = 5;

export const DoneToday = forwardRef<HTMLButtonElement, {
  title: string; entries: DoneEntry[]; open: boolean; capped: boolean; onToggle: () => void;
  onReopen: (e: DoneEntry) => void; onDelete: (e: DoneEntry) => void; onAll: () => void;
}>(function DoneToday({ title, entries, open, capped, onToggle, onReopen, onDelete, onAll }, headRef) {
  const [asking, setAsking] = useState<string | null>(null);
  const shown = capped ? entries.slice(0, DONE_SHOWN) : entries;
  const empty = entries.length === 0;
  return (
    <div className="dn">
      <button ref={headRef} type="button" className="dn-head" aria-expanded={open} aria-controls="dn-list" title="Show or hide what was finished · D" onClick={onToggle}>
        <span className={open ? 'dn-chev open' : 'dn-chev'} aria-hidden="true"><Icon name="chevron" size={14} /></span>
        {title}<span className="dn-count" aria-label={`${entries.length} finished`}>{entries.length}</span>
      </button>
      {open && (
        <div id="dn-list" className="dn-body">
          {empty ? <p className="dn-empty">Nothing closed on this day.</p> : (
            <ul className="dn-rows">
              {shown.map((e) => (
                <li key={e.id} className="dn-row">
                  <span className={e.how === 'no_longer_needed' ? 'dn-mark closed' : 'dn-mark'} aria-hidden="true"><span><Icon name={e.how === 'no_longer_needed' ? 'slash' : 'check'} size={13} /></span></span>
                  <span className="dn-text">
                    <span className="dn-title" title={e.title}>{e.title}</span>
                    <span className="dn-meta">{doneMeta(e).map((m) => <span key={m}>{m}</span>)}</span>
                  </span>
                  <span className="dn-actions">
                    <button type="button" className="dn-btn" onClick={() => onReopen(e)}>{reopenLabel(e)}</button>
                    {!e.recurring && <TaskMenu label={`More for ${e.title}`} items={[{ label: 'Delete', icon: 'alert', danger: true, onClick: () => setAsking(e.id) }]} />}
                  </span>
                  {asking === e.id && (
                    <div className="dn-confirm">
                      <ConfirmInline label={`Delete ${e.title}`} message="Delete this task for good? It cannot be brought back." confirmLabel="Delete" onCancel={() => setAsking(null)} onConfirm={() => { setAsking(null); onDelete(e); }} />
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          {capped && entries.length > DONE_SHOWN && <button type="button" className="link small dn-all" onClick={onAll}>See all {entries.length} on the Tasks screen</button>}
        </div>
      )}
    </div>
  );
});
