/**
 * The coding tasks behind the tasks that were sent to be built, kept fresh while any of them is still going, so a row can say where its
 * task is (building, needs you, ready, PR open...) without opening the Develop screen.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Api, shortTaskId, type DevTask, type TaskItem } from './api.ts';
import { buildStage, type StageInfo } from './task-completion.ts';

const SETTLED = new Set(['pr_opened', 'cancelled', 'discarded']);

export function useDevStages(api: Api, tasks: readonly TaskItem[], everyMs = 20_000) {
  const [dev, setDev] = useState<DevTask[]>([]);
  const wanted = tasks.some((t) => t.status === 'open' && t.devTaskId);
  const load = useCallback(() => { api.devTasks().then(setDev).catch(() => {}); }, [api]);
  useEffect(() => {
    if (!wanted) return;
    load();
    // Nothing to watch once every linked coding task has settled.
    const t = setInterval(load, everyMs);
    return () => clearInterval(t);
  }, [wanted, load, everyMs]);
  const byShort = useMemo(() => new Map(dev.map((d) => [shortTaskId(d.id), d])), [dev]);
  const devOf = useCallback((t: TaskItem): DevTask | undefined => (t.devTaskId ? byShort.get(t.devTaskId) : undefined), [byShort]);
  const stageOf = useCallback((t: TaskItem): StageInfo | undefined => buildStage(t.devTaskId, devOf(t)), [devOf]);
  const allSettled = dev.length > 0 && dev.every((d) => SETTLED.has(d.status));
  return { stageOf, devOf, refresh: load, allSettled };
}
