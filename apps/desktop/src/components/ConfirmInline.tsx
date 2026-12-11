/**
 * The one way to confirm something you cannot take back: a panel right where you clicked (never a browser pop-up), saying what is lost,
 * Cancel focused first, Escape cancels. For things you can take back, use useUndo instead: do it at once and offer Undo.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';

export function ConfirmInline({ label, message, confirmLabel = 'Remove', onConfirm, onCancel, busy = false, tone = 'danger', cancelLabel = 'Cancel' }: { cancelLabel?: string; label: string; message: ReactNode; confirmLabel?: string; onConfirm: () => void; onCancel: () => void; busy?: boolean; /** danger for losing something; primary for a step that needs a second look. */ tone?: 'danger' | 'primary' }) {
  return (
    <div className="cx-panel cx-confirm" role="alertdialog" aria-label={label} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel(); } }}>
      <span className="cx-wait-text">{message}</span>
      <span className="cx-panel-actions">
        <button type="button" className="ghost small" autoFocus onClick={onCancel}>{cancelLabel}</button>
        <button type="button" className={tone === 'danger' ? 'primary small danger-fill' : 'primary small'} disabled={busy} onClick={onConfirm}>{confirmLabel}</button>
      </span>
    </div>
  );
}

/**
 * A button that asks before it acts: clicking it swaps the button for the confirm panel in the same place. No browser pop-up.
 */
export function ConfirmButton({ children, className = 'ghost', ariaLabel, title, disabled = false, message, confirmLabel = 'Remove', tone = 'danger', onConfirm }: {
  children: ReactNode; className?: string; ariaLabel?: string; title?: string; disabled?: boolean; message: ReactNode; confirmLabel?: string; tone?: 'danger' | 'primary'; onConfirm: () => void;
}) {
  const [open, setOpen] = useState(false);
  if (open) {
    return (
      <div style={{ flex: '1 1 100%', minWidth: 0 }}>
        <ConfirmInline label={ariaLabel ?? 'Confirm'} message={message} confirmLabel={confirmLabel} tone={tone} onCancel={() => setOpen(false)} onConfirm={() => { setOpen(false); onConfirm(); }} />
      </div>
    );
  }
  return <button type="button" className={className} disabled={disabled} {...(ariaLabel ? { 'aria-label': ariaLabel } : {})} {...(title ? { title } : {})} onClick={() => setOpen(true)}>{children}</button>;
}

/** A small "what to confirm" holder: ask(id) shows the confirm for that item, clear() hides it. */
export function useConfirm<T = string>(): { asking: T | null; ask: (id: T) => void; clear: () => void } {
  const [asking, setAsking] = useState<T | null>(null);
  return { asking, ask: setAsking, clear: () => setAsking(null) };
}

/**
 * Undo for things that can be taken back: the action happens at once, a bar says what happened with an Undo button for a few seconds.
 * `node` goes once near the bottom of the screen.
 */
export function useUndo(ms = 6000): { show: (message: string, undo: () => void | Promise<void>) => void; node: ReactNode } {
  const [item, setItem] = useState<{ message: string; undo: () => void | Promise<void>; n: number } | null>(null);
  const seq = useRef(0);
  useEffect(() => {
    if (!item) return;
    const t = setTimeout(() => setItem(null), ms);
    return () => clearTimeout(t);
  }, [item, ms]);
  const show = (message: string, undo: () => void | Promise<void>) => setItem({ message, undo, n: ++seq.current });
  const node = item ? (
    <div className="undo-bar" role="status" aria-live="polite" key={item.n}>
      <span>{item.message}</span>
      <button type="button" className="ghost small" onClick={() => { const u = item.undo; setItem(null); void u(); }}>Undo</button>
    </div>
  ) : null;
  return { show, node };
}
