/** Keeps the Pocket status fresh: once when the section opens, every 500 ms while a task runs (or whenever the client pushes). */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PocketClient, PocketStatus } from './pocket-status.ts';

export function usePocketStatus(client: PocketClient | null) {
  const [status, setStatus] = useState<PocketStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const alive = useRef(true);
  const refresh = useCallback(async () => {
    if (!client) return;
    try {
      const s = await client.status();
      if (!alive.current) return;
      setFailed(s == null);
      if (s) setStatus(s);
    } catch {
      if (alive.current) setFailed(true);
    }
  }, [client]);
  useEffect(() => {
    alive.current = true;
    void refresh();
    const off = client?.subscribe?.(() => void refresh());
    return () => { alive.current = false; off?.(); };
  }, [client, refresh]);
  const busy = status?.task?.status === 'running';
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => void refresh(), 500);
    return () => clearInterval(t);
  }, [busy, refresh]);
  return { status, failed, refresh, setStatus };
}
