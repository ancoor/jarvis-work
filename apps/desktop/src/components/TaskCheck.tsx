/**
 * The control that finishes a task: a circle (a circle means "done"; a square would mean "select"), 22 px to look at and 44 px to touch.
 * Hover previews the check; pressing fills it with the accent colour and draws the check, with one ring that expands and fades. With reduced
 * motion the state still changes at once and only a short crossfade is left.
 */
export function TaskCheck({ title, done, leaving, onToggle }: { title: string; done: boolean; leaving: boolean; onToggle: () => void }) {
  const on = done || leaving;
  return (
    <button type="button" className={`tk-check${on ? ' on' : ''}${leaving ? ' burst' : ''}`} aria-pressed={on} aria-label={`${done ? 'Mark not done' : 'Mark done'}: ${title}`} title={done ? 'Done' : 'Mark done (E)'} onClick={onToggle}>
      <span className="tk-check-ring" aria-hidden="true" />
      <svg className="tk-check-svg" viewBox="0 0 24 24" width="22" height="22" fill="none" aria-hidden="true">
        <circle className="tk-check-disc" cx="12" cy="12" r="10" />
        <path className="tk-check-mark" d="M7.2 12.4l3.1 3.1 6.5-7" />
      </svg>
    </button>
  );
}
