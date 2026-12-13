import { Icon } from '../components/Icon.tsx';

/** The text of a summary in its scrolling box, with a caption. Shared by the seam and the info popover. */
export function SummaryBox({ id, caption, text, className = '' }: { id: string; caption: string; text: string; className?: string }) {
  return (
    <div id={id} className={`cc-summary ${className}`.trim()}>
      <div className="cc-summary-caption">{caption}</div>
      <div className="cc-summary-text" tabIndex={0} role="region" aria-label={caption}>{text || 'No summary was kept.'}</div>
    </div>
  );
}

export const SUMMARY_CAPTION = 'What this chat continued from';

export const Chevron = ({ open }: { open: boolean }) => <span className={`cc-chev${open ? ' open' : ''}`} aria-hidden="true"><Icon name="chevron" size={12} /></span>;

/** The title of a popover or phone sheet; the sheet gets a visible Close button. */
export function PopHead({ title, onClose }: { title: string; onClose?: (() => void) | undefined }) {
  return (
    <div className="cc-pophead">
      <div className="sheet-title cc-pop-title">{title}</div>
      {onClose && <button type="button" className="ghost cc-close" aria-label={`Close ${title}`} onClick={onClose}><Icon name="close" size={18} /></button>}
    </div>
  );
}
