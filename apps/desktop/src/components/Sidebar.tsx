/** The main navigation: full sidebar, icon rail or bottom bar depending on width (see design.css). */
import { useEffect, useRef, useState } from 'react';
import { Icon, type IconName } from './Icon.tsx';
import { GROUP_LABEL, visibleNav, type Screen } from '../nav.ts';
import { PHONE, useMedia } from '../use-media.ts';
import { MoreSheet } from './MoreSheet.tsx';
import { countText, navAriaLabel, shortCount, showCount } from '../nav-counts.ts';

/**
 * A count on a navigation item. Shape carries the meaning: a solid amber pill ('amber') is something waiting for YOUR ACTION (drafts to
 * decide); an outlined pill with an icon is information: meetings still to come ('cyan') or approved tasks ('plain').
 */
export interface NavBubble { icon: IconName; count: number; tone: 'cyan' | 'plain' | 'amber'; label: string }

/** True for a moment when the number changes (never on the first draw), so a changed count is noticed without being noisy. */
function usePop(count: number): boolean {
  const before = useRef(count);
  const [pop, setPop] = useState(false);
  useEffect(() => {
    if (before.current === count) return;
    before.current = count;
    setPop(true);
    const t = setTimeout(() => setPop(false), 200);
    return () => clearTimeout(t);
  }, [count]);
  return pop;
}

function Pill({ kind, count, icon }: { kind: string; count: number; icon?: IconName }) {
  const pop = usePop(count);
  return (
    <span className={`nav-pill ${kind}${pop ? ' pop' : ''}`} aria-hidden="true">
      {icon && <Icon name={icon} size={16} />}
      <span className="n-full">{countText(count)}</span>
      <span className="n-short">{shortCount(count)}</span>
    </span>
  );
}

/** The four screens that get their own tab on a phone; everything else is under More. */
const PHONE_TABS: readonly Screen[] = ['today', 'chat', 'tasks', 'inbox'];

export function Sidebar({ screen, onGo, isWork, counts, bubbles = {}, switcher, dots = {}, onQuickAdd, modelChip }: {
  /** The model chip: on a phone it sits in the header next to the workspace (elsewhere the shell draws it in its top bar). */
  modelChip?: React.ReactNode | undefined;
  /** Opens the quick add for a task of any kind. */
  onQuickAdd?: (() => void) | undefined; screen: Screen; onGo: (s: Screen) => void; isWork: boolean; counts: Partial<Record<Screen, number>>; bubbles?: Partial<Record<Screen, NavBubble[]>>; switcher?: React.ReactNode; /** Something on that screen needs a look: an amber dot, with the reason as its name. */ dots?: Partial<Record<Screen, string>> }) {
  const phone = useMedia(PHONE);
  const [more, setMore] = useState(false);
  const moreBtn = useRef<HTMLButtonElement>(null);
  if (phone) {
    const all = visibleNav(isWork).flatMap((g) => g.items);
    const tabs = PHONE_TABS.map((id) => all.find((n) => n.id === id)).filter((n): n is NonNullable<typeof n> => n !== undefined);
    const rest = all.filter((n) => !PHONE_TABS.includes(n.id));
    const inMore = rest.some((n) => n.id === screen);
    return (
      <>
        <header className="m-topbar">{switcher}{modelChip}{onQuickAdd && <button type="button" className="qa-fab" onClick={onQuickAdd} aria-label="Add a task" title="Add a task"><Icon name="plus" size={20} /></button>}</header>
        <nav className={isWork ? 'sidebar phone-bar is-work' : 'sidebar phone-bar'} aria-label="Main">
          {tabs.map((n) => {
            const waiting = counts[n.id] ?? 0;
            const mine = (bubbles[n.id] ?? []).filter((b) => showCount(b.count));
            const action = mine.filter((b) => b.tone === 'amber');
            const name = navAriaLabel(n.label, mine.map((b) => b.label), waiting);
            return (
              <button key={n.id} className={screen === n.id ? 'nav active' : 'nav'} aria-current={screen === n.id ? 'page' : undefined} aria-label={name} onClick={() => onGo(n.id)}>
                <Icon name={n.icon} />
                <span className="nav-label">{n.label}</span>
                {action.map((b) => <Pill key={`${b.tone}-${b.icon}`} kind="action" count={b.count} />)}
                {showCount(waiting) && <Pill kind="action" count={waiting} />}
              </button>
            );
          })}
          <button ref={moreBtn} className={inMore ? 'nav active' : 'nav'} aria-haspopup="dialog" aria-expanded={more} aria-label={inMore ? `More, ${rest.find((n) => n.id === screen)?.label} is open` : 'More'} onClick={() => setMore(true)}>
            <Icon name="more" />
            <span className="nav-label">More</span>
          </button>
        </nav>
        {more && <MoreSheet returnTo={moreBtn} items={rest} screen={screen} counts={counts} onGo={onGo} onClose={() => setMore(false)} />}
      </>
    );
  }
  return (
    <nav className={isWork ? 'sidebar is-work' : 'sidebar'} aria-label="Main">
      <div className="brand"><span className="brand-mark" aria-hidden="true">J</span><span className="brand-name">JARVIS</span></div>
      {switcher}
      {onQuickAdd && <button type="button" className="qa-btn" onClick={onQuickAdd} aria-label="Add a task" title="Add a task (Ctrl+Alt+N)"><Icon name="plus" size={18} /><span className="qa-label">Add task</span><kbd className="qa-kbd" aria-hidden="true">Ctrl+Alt+N</kbd></button>}
      {visibleNav(isWork).map(({ group, items }) => (
        <div className={`nav-group g-${group}`} key={group} role="group" aria-label={GROUP_LABEL[group] || (group === 'settings' ? 'Settings' : 'Home')}>
          {GROUP_LABEL[group] && <div className="nav-group-label">{GROUP_LABEL[group]}</div>}
          {items.map((n) => {
            const waiting = counts[n.id] ?? 0;
            const mine = (bubbles[n.id] ?? []).filter((b) => showCount(b.count));
            const info = mine.filter((b) => b.tone !== 'amber');
            const action = mine.filter((b) => b.tone === 'amber');
            const dot = dots[n.id];
            const name = navAriaLabel(n.label, [...mine.map((b) => b.label), ...(dot ? [dot] : [])], waiting);
            return (
              <button key={n.id} className={`${screen === n.id ? 'nav active' : 'nav'}${info.length > 0 ? ' has-info' : ''}`} aria-current={screen === n.id ? 'page' : undefined} aria-label={name} title={name} onClick={() => onGo(n.id)}>
                <Icon name={n.icon} />
                <span className="nav-label">{n.label}</span>
                {info.length > 0 && (
                  <span className="nav-bubbles">
                    {info.map((b) => <Pill key={`${b.tone}-${b.icon}`} kind={b.tone === 'cyan' ? 'info cyan' : 'info'} count={b.count} icon={b.icon} />)}
                  </span>
                )}
                {action.map((b) => <Pill key={`${b.tone}-${b.icon}`} kind="action" count={b.count} />)}
                {showCount(waiting) && <Pill kind="action" count={waiting} />}
                {dot && <span className="nav-dot" aria-hidden="true" />}
                {info.length > 0 && action.length === 0 && !showCount(waiting) && <span className="nav-corner" aria-hidden="true">{shortCount(info[0]!.count)}</span>}
              </button>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
