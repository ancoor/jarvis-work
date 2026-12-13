/** Everything that is not one of the four tabs on the phone: the same screens, one tap away, in a sheet. */
import type { RefObject } from 'react';
import { Icon } from './Icon.tsx';
import { Sheet } from './Sheet.tsx';
import type { NavItem, Screen } from '../nav.ts';
import { showCount, countText } from '../nav-counts.ts';

export function MoreSheet({ items, screen, counts, onGo, onClose, returnTo }: { returnTo: RefObject<HTMLElement | null>; items: readonly NavItem[]; screen: Screen; counts: Partial<Record<Screen, number>>; onGo: (s: Screen) => void; onClose: () => void }) {
  return (
    <Sheet label="More" onClose={onClose} className="more-sheet" returnTo={returnTo}>
      <div className="sheet-grip" aria-hidden="true" />
      <h2 className="sheet-title">More</h2>
      <ul className="more-list">
        {items.map((n) => {
          const c = counts[n.id] ?? 0;
          return (
            <li key={n.id}>
              <button type="button" className={`more-row${screen === n.id ? ' active' : ''}`} aria-current={screen === n.id ? 'page' : undefined} onClick={() => { onClose(); onGo(n.id); }}>
                <Icon name={n.icon} />
                <span className="more-label">{n.label}</span>
                {showCount(c) && <span className="more-count" aria-label={`${c} waiting`}>{countText(c)}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}
