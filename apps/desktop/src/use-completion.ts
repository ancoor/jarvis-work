/**
 * Finishing a task, the same way on every screen: the row slides away, the work is saved, and a toast offers Undo for a few seconds (and
 * "How?" to say how it was done). Undo puts the task back exactly as it was, including a repeating task's old date and a draft that was
 * marked already done. Keys while the toast is up: Z undoes, Shift+E opens "How?".
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Api, type TaskItem } from './api.ts';
import { friendlyError } from './errors.ts';
import type { CompletedHow, ToastData } from './task-completion.ts';

export const TOAST_MS = 6000;
export const COLLAPSE_MS = 360;

const errText = (e: unknown): string => friendlyError(e instanceof Error ? e.message : String(e));
const typing = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
};
const reducedMotion = (): boolean => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function useCompletion(api: Api, opts: { onChanged?: () => void; onError?: (message: string) => void } = {}) {
  const [leaving, setLeaving] = useState<Set<string>>(new Set());
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [toast, setToast] = useState<ToastData | null>(null);
  const [howOpen, setHowOpen] = useState(false);
  // Everything finished in this session: a repeating task and a draft marked done need what the server does not keep (its old date, that it was a draft).
  const [log, setLog] = useState<ToastData[]>([]);
  const [sessionAt, setSessionAt] = useState<Record<string, string>>({});
  const logRef = useRef<ToastData[]>([]);
  logRef.current = log;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const busy = useRef(new Set<string>());
  const toastRef = useRef<ToastData | null>(null);
  toastRef.current = toast;
  const live = useRef(opts);
  live.current = opts;

  const stopTimer = () => { if (timer.current) clearTimeout(timer.current); timer.current = undefined; };
  const startTimer = useCallback(() => {
    stopTimer();
    timer.current = setTimeout(() => { setToast(null); setHowOpen(false); }, TOAST_MS);
  }, []);
  useEffect(() => () => stopTimer(), []);

  const drop = (set: React.Dispatch<React.SetStateAction<Set<string>>>, id: string) => set((s) => { const n = new Set(s); n.delete(id); return n; });

  /** Finish a task. `how` is optional: one tap finishes it, and "How?" on the toast can say more afterwards. */
  const complete = useCallback(async (task: TaskItem, how?: CompletedHow) => {
    if (busy.current.has(task.id)) return;
    busy.current.add(task.id);
    const wasDraft = !task.confirmed;
    setLeaving((l) => new Set(l).add(task.id));
    setTimeout(() => { setHidden((h) => new Set(h).add(task.id)); drop(setLeaving, task.id); }, reducedMotion() ? 0 : COLLAPSE_MS);
    try {
      const after = await api.completeTask(task.id, how ? { how } : {});
      const recurring = after.status !== 'done';
      const data: ToastData = {
        id: task.id, title: task.title, how: after.completedHow ?? how ?? (wasDraft ? 'already_done' : 'done_by_me'),
        recurring, wasDraft, ...(task.devTaskId ? { built: true } : {}), ...(after.dueAt && recurring ? { nextDue: after.dueAt } : {}), ...(task.dueAt ? { oldDueAt: task.dueAt } : {}), ...(after.completedLink ? { link: after.completedLink } : {}),
      };
      setToast(data);
      setLog((l) => [...l.filter((x) => x.id !== task.id), data]);
      setSessionAt((m) => ({ ...m, [task.id]: new Date().toISOString() }));
      setHowOpen(false);
      startTimer();
      live.current.onChanged?.();
    } catch (e) {
      drop(setLeaving, task.id);
      drop(setHidden, task.id);
      live.current.onError?.(errText(e));
    } finally {
      busy.current.delete(task.id);
    }
  }, [api, startTimer]);

  /** Put a finished task back exactly as it was: the one way to reopen, used by the toast's Undo and by the Done list. */
  const reopen = useCallback(async (id: string): Promise<boolean> => {
    if (busy.current.has(id)) return false;
    busy.current.add(id);
    const t = logRef.current.find((x) => x.id === id);
    try {
      if (t?.recurring) await api.updateTask(id, { dueAt: t.oldDueAt ?? null });
      else await api.reopenTask(id, t?.wasDraft ? { draft: true } : {});
      drop(setHidden, id);
      setLog((l) => l.filter((x) => x.id !== id));
      if (toastRef.current?.id === id) { stopTimer(); setToast(null); setHowOpen(false); }
      live.current.onChanged?.();
      return true;
    } catch (e) {
      live.current.onError?.(errText(e));
      return false;
    } finally {
      busy.current.delete(id);
    }
  }, [api]);
  const undo = useCallback(async () => { if (toast) await reopen(toast.id); }, [toast, reopen]);

  /** A task that was deleted is not coming back: forget it here too. */
  const forget = useCallback((id: string) => {
    setLog((l) => l.filter((x) => x.id !== id));
    if (toastRef.current?.id === id) { stopTimer(); setToast(null); setHowOpen(false); }
  }, []);

  /** Say how it was done, after the fact. */
  const record = useCallback(async (how: CompletedHow, extra: { note?: string; link?: string } = {}) => {
    const t = toast;
    if (!t) return;
    try {
      const after = await api.setTaskCompletion(t.id, { how, ...extra });
      setToast({ ...t, how: after.completedHow ?? how, ...(after.completedLink ? { link: after.completedLink } : {}) });
      startTimer();
      live.current.onChanged?.();
    } catch (e) {
      live.current.onError?.(errText(e));
    }
  }, [api, toast, startTimer]);

  /** The toast waits while the pointer or focus is on it. */
  const hold = useCallback((on: boolean) => { if (on) stopTimer(); else if (toast) startTimer(); }, [toast, startTimer]);

  useEffect(() => {
    if (!toast) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return;
      if (e.key === 'z' || e.key === 'Z') { e.preventDefault(); void undo(); }
      else if (e.key === 'E' && e.shiftKey) { e.preventDefault(); setHowOpen((o) => !o); if (!howOpen) stopTimer(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toast, undo, howOpen]);

  const clearHidden = useCallback(() => { setHidden(new Set()); }, []);
  const dismiss = useCallback(() => { stopTimer(); setToast(null); setHowOpen(false); }, []);

  return { leaving, hidden, toast, howOpen, setHowOpen, complete, undo, reopen, forget, log, sessionAt, record, hold, clearHidden, dismiss };
}

export type Completion = ReturnType<typeof useCompletion>;
