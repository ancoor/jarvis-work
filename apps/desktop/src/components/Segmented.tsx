/** A row of tabs for one screen's sections. Arrow keys move between them; the selected one is announced. */
import { useRef } from 'react';

export function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: readonly { id: T; label: string }[]; label: string }) {
  const list = useRef<HTMLDivElement>(null);
  const move = (e: React.KeyboardEvent, i: number) => {
    const next = e.key === 'ArrowRight' ? (i + 1) % options.length : e.key === 'ArrowLeft' ? (i - 1 + options.length) % options.length : e.key === 'Home' ? 0 : e.key === 'End' ? options.length - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    onChange(options[next]!.id);
    requestAnimationFrame(() => list.current?.querySelectorAll<HTMLElement>('[role=tab]')[next]?.focus());
  };
  return (
    <div className="seg" role="tablist" aria-label={label} ref={list}>
      {options.map((o, i) => (
        <button key={o.id} type="button" role="tab" id={`seg-${o.id}`} aria-selected={value === o.id} tabIndex={value === o.id ? 0 : -1} className={value === o.id ? 'seg-tab on' : 'seg-tab'} onKeyDown={(e) => move(e, i)} onClick={() => onChange(o.id)}>{o.label}</button>
      ))}
    </div>
  );
}
