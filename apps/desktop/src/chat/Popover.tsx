/**
 * A non-modal popover for the chat header, drawn in a portal (the sticky header has a backdrop filter that would trap and clip a child).
 * Fixed below its button, left edges aligned, kept inside the window. Click outside or Tab out closes it; Escape closes it and gives
 * focus back to the button.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';

export function Popover({ anchor, label, className, width, onClose, children, focusRef, above = false }: {
  anchor: RefObject<HTMLElement | null>; label: string; className: string; width: number; onClose: () => void; children: ReactNode;
  /** What takes focus on open (default: the popover itself). */
  focusRef?: RefObject<HTMLElement | null>;
  /** Open upward, right edges aligned (for a button at the bottom of the window). */
  above?: boolean;
}) {
  const pop = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top?: number; bottom?: number; left: number; maxHeight?: number; ready: boolean }>({ left: 0, ready: false });

  useLayoutEffect(() => {
    const place = () => {
      const r = anchor.current?.getBoundingClientRect();
      if (!r) return;
      const w = Math.min(width, window.innerWidth - 16);
      if (above) {
        setPos({ bottom: Math.round(window.innerHeight - r.top + 8), maxHeight: Math.max(120, Math.round(r.top - 16)), left: Math.round(Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8))), ready: true });
        return;
      }
      setPos({ top: Math.round(r.bottom + 8), left: Math.round(Math.max(8, Math.min(r.left, window.innerWidth - w - 8))), ready: true });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [anchor, width, above]);

  // Focus moves in once the popover is placed (a hidden element cannot take focus).
  useEffect(() => { if (pos.ready) (focusRef?.current ?? pop.current)?.focus(); }, [pos.ready, focusRef]);

  useEffect(() => {
    const away = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!pop.current?.contains(t) && !anchor.current?.contains(t)) onClose();
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [anchor, onClose]);

  const key = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); anchor.current?.focus(); }
  };
  const blur = (e: React.FocusEvent) => {
    const to = e.relatedTarget as Node | null;
    if (to && !pop.current?.contains(to) && !anchor.current?.contains(to)) onClose();
  };

  return createPortal(
    <div ref={pop} className={`cc-pop ${className}`} role="dialog" aria-label={label} tabIndex={-1} onKeyDown={key} onBlur={blur}
      style={{ ...(pos.top !== undefined ? { top: pos.top } : {}), ...(pos.bottom !== undefined ? { bottom: pos.bottom, maxHeight: pos.maxHeight, overflowY: 'auto' as const } : {}), left: pos.left, width, visibility: pos.ready ? 'visible' : 'hidden' }}>
      {children}
    </div>,
    document.body,
  );
}
