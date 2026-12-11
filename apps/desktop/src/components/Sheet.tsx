/**
 * A bottom sheet for the phone: drawn above everything (in a portal, so no stacking context of the page can paint over it), with a dim
 * backdrop that closes it, Tab kept inside it, the page behind it inert, and focus handed back to what opened it.
 */
import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Sheet({ label, onClose, children, className = '', returnTo }: { label: string; onClose: () => void; children: ReactNode; className?: string; /** What gets focus when the sheet closes (a click does not always focus its button). */ returnTo?: RefObject<HTMLElement | null> }) {
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(typeof document !== 'undefined' ? document.activeElement : null);

  useEffect(() => {
    const page = document.querySelector('.app');
    page?.setAttribute('inert', '');
    return () => {
      page?.removeAttribute('inert');
      // After the page is live again: an inert element cannot take focus.
      const o = returnTo?.current ?? opener.current;
      if (o instanceof HTMLElement && o.isConnected && o !== document.body) o.focus();
    };
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); return; }
    if (e.key !== 'Tab') return;
    const items = [...(panel.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].filter((el) => el.offsetParent !== null);
    if (items.length === 0) { e.preventDefault(); return; }
    const first = items[0]!, last = items[items.length - 1]!;
    const at = document.activeElement;
    if (e.shiftKey && (at === first || !panel.current?.contains(at))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (at === last || !panel.current?.contains(at))) { e.preventDefault(); first.focus(); }
  };

  return createPortal(
    <>
      <div className="sheet-scrim" data-testid="sheet-scrim" onClick={onClose} />
      <div ref={panel} className={`sheet ${className}`.trim()} role="dialog" aria-modal="true" aria-label={label} onKeyDown={onKeyDown}>
        {children}
      </div>
    </>,
    document.body,
  );
}
