/**
 * The navigation as data. Daily screens on top, a "Tools" group, and one Settings row pinned to the bottom. Old screen ids (Approvals,
 * Notifications, Connections, Providers, Usage, Backup, and the ids optional features add) are still understood: notifications from the
 * server and links inside screens use them, and `resolveScreen` sends each to its new home (and tab). Features add their own rows and old
 * ids through features.ts.
 */
import type { IconName } from './components/Icon.tsx';
import { featureNav, featureRedirects } from './features.ts';

/** The screens the app itself has. */
export type CoreScreen = 'chat' | 'today' | 'tasks' | 'inbox' | 'develop' | 'research' | 'settings';

/** The screens that have a row in the navigation: the core ones, and the ones features add. */
export type NavScreen = CoreScreen | (string & {});

/** Every id a link or a notification may carry, old and new. */
export type Screen = NavScreen | 'notifications' | 'approvals' | 'backup' | 'devices' | 'connections' | 'providers' | 'usage';

/** The tabs inside Settings, and the tabs of the screens features add. */
export type Tab = 'connections' | 'providers' | 'usage' | 'backup' | 'devices' | (string & {});

export type NavGroup = 'primary' | 'tools' | 'settings';

export interface NavItem {
  id: NavScreen;
  label: string;
  icon: IconName;
  group: NavGroup;
  /** Only shown outside a Work workspace. */
  hideInWork?: boolean;
}

const CORE_NAV: readonly NavItem[] = [
  { id: 'today', label: 'Today', icon: 'today', group: 'primary' },
  { id: 'chat', label: 'Chat', icon: 'chat', group: 'primary' },
  { id: 'tasks', label: 'Tasks', icon: 'tasks', group: 'primary' },
  { id: 'inbox', label: 'Inbox', icon: 'approvals', group: 'primary' },
  { id: 'develop', label: 'Develop', icon: 'develop', group: 'primary' },
  { id: 'research', label: 'Research', icon: 'research', group: 'tools' },
  { id: 'settings', label: 'Settings', icon: 'sliders', group: 'settings' },
];

/** The core rows, then the ones features add (each group keeps that order). */
export const NAV: readonly NavItem[] = [...CORE_NAV, ...featureNav()];

export const GROUP_LABEL: Record<NavGroup, string> = { primary: '', tools: 'Tools', settings: '' };

/** The groups to show, each with its items. A Work workspace has none of the rows marked `hideInWork`. */
export function visibleNav(isWork: boolean): { group: NavGroup; items: NavItem[] }[] {
  const out: { group: NavGroup; items: NavItem[] }[] = [];
  for (const g of ['primary', 'tools', 'settings'] as const) {
    const items = NAV.filter((n) => n.group === g && !(isWork && n.hideInWork));
    if (items.length) out.push({ group: g, items });
  }
  return out;
}

/** Where an id (old or new) lives now. Unknown ids land on Chat. */
export function resolveScreen(id: string): { screen: NavScreen; tab?: Tab } {
  switch (id) {
    case 'approvals': case 'notifications': return { screen: 'inbox' };
    case 'connections': case 'providers': case 'usage': case 'backup': case 'devices': return { screen: 'settings', tab: id };
    case 'settings': return { screen: 'settings' };
    default: {
      const moved = featureRedirects()[id];
      if (moved) return moved.tab ? { screen: moved.screen, tab: moved.tab } : { screen: moved.screen };
      return NAV.some((n) => n.id === id) ? { screen: id as NavScreen } : { screen: 'chat' };
    }
  }
}

export const isHiddenInWork = (screen: string): boolean => NAV.some((n) => n.id === resolveScreen(screen).screen && n.hideInWork);

/** The tabs of Settings, in order. */
export const SETTINGS_TABS: readonly { id: Tab; label: string; blurb: string }[] = [
  { id: 'connections', label: 'Connections', blurb: 'Accounts and sign-ins' },
  { id: 'providers', label: 'Models', blurb: 'Which AI models to use' },
  { id: 'usage', label: 'Usage', blurb: 'Spend and limits' },
  { id: 'backup', label: 'Backup', blurb: 'Copies and recovery key' },
  { id: 'devices', label: 'Phone & devices', blurb: 'Use JARVIS on your phone' },
];
