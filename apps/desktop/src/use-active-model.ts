/**
 * The owner's one active model, fetched once and shared by everything that shows it (the chip, Settings > Models, the chat's
 * "Answering with" line). It refetches when the window comes back and every half minute, so a second window or a changed
 * connection never leaves a stale chip.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Api, ActiveModelView, PickerModel } from './api.ts';
import { announcement, type Choice } from './active-model.ts';
import { friendlyError } from './errors.ts';

export interface ActiveModelStore {
  view: ActiveModelView | null;
  models: PickerModel[];
  loading: boolean;
  /** Something went wrong in plain words, or null. */
  error: string | null;
  /** What a screen reader should hear after a change (a polite live region). */
  announce: string;
  /** Choose a model for everything. Resolves with whether it worked. */
  choose: (c: Choice) => Promise<boolean>;
  refresh: () => void;
}

export function useActiveModel(api: Api, workspaceId: string, everyMs = 30_000): ActiveModelStore {
  const [view, setView] = useState<ActiveModelView | null>(null);
  const [models, setModels] = useState<PickerModel[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  const latest = useRef({ workspaceId, view });
  latest.current = { workspaceId, view };

  const load = useCallback(() => {
    const ws = latest.current.workspaceId || undefined;
    Promise.all([api.activeModel(ws), api.models(ws)])
      .then(([v, m]) => { setView(v); setModels(m.models); setError(null); })
      .catch((e) => setError(friendlyError(e instanceof Error ? e.message : String(e))))
      .finally(() => setLoading(false));
  }, [api]);

  useEffect(() => {
    load();
    const t = setInterval(load, everyMs);
    const onFocus = () => load();
    window.addEventListener('focus', onFocus);
    return () => { clearInterval(t); window.removeEventListener('focus', onFocus); };
  }, [load, workspaceId, everyMs]);

  const choose = useCallback(async (c: Choice): Promise<boolean> => {
    try {
      const v = await api.setActiveModel(c.mode, c.pin, latest.current.workspaceId || undefined);
      setView(v);
      setError(null);
      setAnnounce(announcement(v));
      // The list of models carries per-workspace facts and health: refresh it quietly.
      api.models(latest.current.workspaceId || undefined).then((m) => setModels(m.models)).catch(() => {});
      return true;
    } catch (e) {
      setError(friendlyError(e instanceof Error ? e.message : String(e)));
      return false;
    }
  }, [api]);

  return { view, models, loading, error, announce, choose, refresh: load };
}
