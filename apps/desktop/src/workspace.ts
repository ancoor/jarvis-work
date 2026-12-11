/**
 * The active workspace, owned by the app shell so every screen and the switcher agree on it.
 * The choice is remembered on this computer; an id that no longer exists falls back to the first workspace.
 */
import { useCallback, useEffect, useState } from 'react';
import type { Api, Workspace } from './api.ts';

const KEY = 'jarvis.workspace';

const remembered = (): string => { try { return localStorage.getItem(KEY) ?? ''; } catch { return ''; } };
const remember = (id: string): void => { try { localStorage.setItem(KEY, id); } catch { /* private window: it just will not be remembered */ } };

/** The workspace to use: the remembered one if it still exists, else the first. */
export function pickWorkspace(list: readonly Workspace[], wanted: string): string {
  return list.find((w) => w.id === wanted)?.id ?? list[0]?.id ?? '';
}

export const isWorkType = (type: string | undefined): boolean => type === 'company';

/** Sample of the name a new workspace gets its type from; the owner now picks the type explicitly. */
export function useWorkspaces(api: Api) {
  const [list, setList] = useState<Workspace[]>([]);
  const [activeId, setActiveId] = useState('');
  const [ready, setReady] = useState(false);

  useEffect(() => {
    (async () => {
      let ws = await api.workspaces();
      if (ws.length === 0) { await api.createWorkspace('Personal', 'personal'); ws = await api.workspaces(); }
      setList(ws);
      // What the server remembers wins (it is written to a file, so it survives a hard close); the browser copy is the fallback.
      const saved = await api.activeWorkspace().catch(() => ({ id: null as string | null }));
      setActiveId(pickWorkspace(ws, saved.id ?? remembered()));
      setReady(true);
    })().catch(() => setReady(true));
  }, [api]);

  const select = useCallback((id: string) => {
    setActiveId(id);
    remember(id);
    void api.setActiveWorkspace(id).catch(() => {});
  }, [api]);

  const create = useCallback(async (name: string, kind: 'personal' | 'work'): Promise<void> => {
    const r = await api.createWorkspace(name.trim(), kind === 'work' ? 'company' : 'personal');
    const ws = await api.workspaces();
    setList(ws);
    select(r.id);
  }, [api, select]);

  const active = list.find((w) => w.id === activeId);
  return { list, activeId, active, ready, select, create, isWork: isWorkType(active?.type) };
}
