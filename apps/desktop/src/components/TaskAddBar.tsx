/**
 * The add bar on the Tasks screen: one line (Enter adds), with the deadline, repeat and importance as small choices under it. It reads
 * a deadline out of plain words the same way the Add task sheet does ("call the bank tomorrow at 10"), and what it understood is shown.
 */
import { useState } from 'react';
import { dueFor, shortcutOf, toLocalInput, type DueShortcut } from '../task-draft.ts';
import { whenFromWords } from '../quick-add.ts';

export interface NewTask { title: string; dueAt?: string; priority: 'normal' | 'high'; recurrence: 'none' | 'daily' | 'weekly' | 'monthly' }

const SHORTCUTS: Array<{ k: DueShortcut; label: string }> = [{ k: 'today', label: 'Today' }, { k: 'tomorrow', label: 'Tomorrow' }, { k: 'next-week', label: 'Next week' }];

export function TaskAddBar({ onAdd }: { onAdd: (t: NewTask) => Promise<void> }) {
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const [picking, setPicking] = useState(false);
  const [high, setHigh] = useState(false);
  const [repeat, setRepeat] = useState<NewTask['recurrence']>('none');
  const [busy, setBusy] = useState(false);
  const now = new Date();
  const guess = !due ? whenFromWords(title, now) : undefined;
  const text = (guess ? guess.rest : title).trim();
  const has = !!due || !!guess;
  const chosen = shortcutOf(due, now);

  async function save() {
    if (!text || busy) return;
    setBusy(true);
    try {
      const at = due ? new Date(due) : guess?.at;
      await onAdd({ title: text, ...(at ? { dueAt: at.toISOString() } : {}), priority: high ? 'high' : 'normal', recurrence: at ? repeat : 'none' });
      setTitle(''); setDue(''); setPicking(false); setHigh(false); setRepeat('none');
    } finally {
      setBusy(false);
    }
  }
  const pick = (k: DueShortcut) => { setPicking(false); setDue(chosen === k ? '' : toLocalInput(dueFor(k, now))); };

  return (
    <form className="ab" onSubmit={(e) => { e.preventDefault(); void save(); }} aria-label="Add a task">
      <div className="ab-row">
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What needs doing?  Press Enter to add" aria-label="New task" maxLength={300} autoComplete="off" />
        <button className="primary" type="submit" disabled={!text || busy}>{busy ? 'Adding…' : 'Add'}</button>
      </div>
      <div className="ab-chips" role="group" aria-label="Deadline and options">
        {SHORTCUTS.map((s) => <button key={s.k} type="button" className={chosen === s.k ? 'ab-chip on' : 'ab-chip'} aria-pressed={chosen === s.k} onClick={() => pick(s.k)}>{s.label}</button>)}
        <button type="button" className={picking || (due && !chosen) ? 'ab-chip on' : 'ab-chip'} aria-pressed={picking || (!!due && !chosen)} onClick={() => setPicking(!picking)}>{due && !chosen ? new Date(due).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : 'Pick date…'}</button>
        {has && (
          <label className="ab-chip ab-select">Repeat
            <select value={repeat} onChange={(e) => setRepeat(e.target.value as NewTask['recurrence'])} aria-label="Repeat">
              <option value="none">Never</option><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option>
            </select>
          </label>
        )}
        <button type="button" className={high ? 'ab-chip on' : 'ab-chip'} aria-pressed={high} onClick={() => setHigh(!high)}>{high ? 'Important' : 'Mark important'}</button>
      </div>
      {picking && <input type="datetime-local" className="ab-date" value={due} onChange={(e) => setDue(e.target.value)} aria-label="Deadline" />}
      {guess && <div className="ab-guess muted small" role="status">Due {guess.label}. <button type="button" className="link small" onClick={() => setTitle(guess.rest)}>Keep it out of the deadline</button></div>}
    </form>
  );
}
