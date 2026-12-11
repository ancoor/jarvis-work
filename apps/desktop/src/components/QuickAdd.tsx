/**
 * Quick add: a task from anywhere in the app (any kind: an errand, a call, a bill, work or personal; not only coding). One line, an
 * optional deadline, Enter to save. Chat does the same by voice or text: "remind me to call the bank tomorrow at 10".
 */
import { useEffect, useRef, useState } from 'react';
import { Sheet } from './Sheet.tsx';
import { Icon } from './Icon.tsx';
import { friendlyError } from '../errors.ts';
import { whenFromWords } from '../quick-add.ts';

export function QuickAdd({ onAdd, onClose, workspaceName }: { onAdd: (input: { title: string; dueAt?: string; priority: 'normal' | 'high' }) => Promise<void>; onClose: () => void; workspaceName?: string | undefined }) {
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const [high, setHigh] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);

  // "call the bank tomorrow at 10" fills the deadline for you; typing a deadline yourself wins.
  const guess = !due ? whenFromWords(title, new Date()) : undefined;

  async function save() {
    const text = (guess ? guess.rest : title).trim();
    if (!text || busy) return;
    setBusy(true);
    setError(null);
    try {
      const dueAt = due ? new Date(due).toISOString() : guess?.at.toISOString();
      await onAdd({ title: text, ...(dueAt ? { dueAt } : {}), priority: high ? 'high' : 'normal' });
      onClose();
    } catch (e) {
      setError(friendlyError(e instanceof Error ? e.message : String(e)));
      setBusy(false);
    }
  }

  return (
    <Sheet label="Add a task" onClose={onClose} className="quick-sheet">
      <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div className="sheet-grip" aria-hidden="true" />
        <h2 className="sheet-title">Add a task</h2>
        <input ref={input} className="qa-input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What needs doing? e.g. Call the bank tomorrow at 10" aria-label="Task" maxLength={300} autoComplete="off" />
        {guess && <div className="qa-guess" role="status"><Icon name="clock" size={14} /> Due {guess.label}. <button type="button" className="rp-link rp-switch" onClick={() => setTitle(guess.rest)}>Keep it out of the deadline</button></div>}
        <div className="qa-row">
          <label className="qa-field"><span>Deadline (optional)</span><input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} aria-label="Deadline" /></label>
          <label className="qa-check"><input type="checkbox" checked={high} onChange={(e) => setHigh(e.target.checked)} /> Important</label>
        </div>
        {error && <div className="error small" role="alert">{error}</div>}
        <div className="qa-actions">
          <span className="muted small">{workspaceName ? `Goes in ${workspaceName}.` : ''} Works for anything, not only coding.</span>
          <span className="cx-panel-actions">
            <button type="button" className="ghost" onClick={onClose}>Cancel</button>
            <button type="submit" className="primary" disabled={busy || !(guess ? guess.rest : title).trim()}>{busy ? 'Adding…' : 'Add task'}</button>
          </span>
        </div>
      </form>
    </Sheet>
  );
}
