/** Which notifications should pop up on the desktop (pure, so it can be tested). */
export interface Notice {
  id: string;
  kind: string;
  title: string;
  body?: string;
  screen?: string;
  /** The workspace it belongs to; none means it shows in every workspace. */
  workspaceId?: string;
  silent: boolean;
  createdAt: string;
  readAt?: string;
}

/**
 * Returns the notifications to show as desktop pop-ups and records every id it has looked at.
 * Nothing pops on the first look (that would replay old notices when the app opens), nothing that is already
 * read, and nothing that arrived during quiet hours.
 */
export function popupsToShow(items: readonly Notice[], seen: Set<string>, firstLoad: boolean): Notice[] {
  const fresh = items.filter((n) => !seen.has(n.id));
  for (const n of items) seen.add(n.id);
  if (firstLoad) return [];
  return fresh.filter((n) => !n.readAt && !n.silent).slice(0, 3);
}
