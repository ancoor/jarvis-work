/**
 * Approvals (Phase 5, spec Modules 15/17): things JARVIS wants to do that need
 * your yes. Each card says what, with which account (work or personal), to whom,
 * with what data, and which untrusted source was in play. Doing nothing means no.
 */
import { useEffect, useState } from 'react';
import { Api, type ToolApproval } from '../api.ts';
import { Icon } from '../components/Icon.tsx';
import { friendlyError } from '../errors.ts';

const errText = (e: unknown): string => friendlyError(e instanceof Error ? e.message : String(e));

/** Polls the pending approvals; the sidebar uses it for a badge. */
export function usePendingApprovals(api: Api, workspaceId: string, everyMs = 5000): { items: ToolApproval[]; refresh: () => void } {
  const [items, setItems] = useState<ToolApproval[]>([]);
  const refresh = () => { if (workspaceId) api.toolApprovals(workspaceId).then(setItems).catch(() => setItems([])); };
  // Switching workspace shows that workspace's approvals at once, not the previous one's until the next poll.
  useEffect(() => {
    setItems([]);
    refresh();
    const t = setInterval(refresh, everyMs);
    return () => clearInterval(t);
  }, [workspaceId]); // eslint-disable-line react-hooks/exhaustive-deps
  return { items, refresh };
}

export function Approvals({ api, items, refresh, embedded = false }: { api: Api; items: ToolApproval[]; refresh: () => void; /** Inside the Inbox: a section under its heading, with no page title of its own. */ embedded?: boolean }) {
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function answer(id: string, approved: boolean) {
    setError(null);
    try {
      const r = await api.resolveToolApproval(id, approved);
      setMessage(r.kind === 'ok' ? 'Done.' : r.reason ?? 'Nothing was done.');
    } catch (e) {
      setError(errText(e));
    }
    refresh();
  }

  return (
    <div className={embedded ? 'approvals embedded' : 'approvals'}>
      {embedded ? <h2 className="inbox-h">Needs your yes <span className="inbox-n">{items.length}</span></h2> : <h1>Approvals</h1>}
      {!embedded && <p className="muted">JARVIS asks before it sends, posts or changes anything. If you do nothing, it does nothing.</p>}
      {error && <div className="error" role="alert">{error}</div>}
      {message && <div className="muted small" role="status">{message}</div>}
      {items.length === 0 && <div className="muted">Nothing is waiting for you.</div>}
      {items.map((a) => (
        <section key={a.id} className="approval-card">
          <div><b>{a.prompt.action}</b> <span className="muted small">with {a.prompt.account}</span></div>
          {a.prompt.untrustedSources.length > 0 && (
            <div className="approval-warn" role="note"><Icon name="alert" size={16} /><span><b>Read this first.</b> JARVIS had read content from outside before asking ({a.prompt.untrustedSources.join('; ')}). Someone else may have written it, so check this is really what you want.</span></div>
          )}
          {a.prompt.targets.length > 0 && <div className="small">To: {a.prompt.targets.join(', ')}</div>}
          <div className="muted small">What will be sent</div>
          <pre>{a.prompt.dataPreview}</pre>
          <div className="row-end">
            <button className="ghost" onClick={() => void answer(a.id, false)}>Deny</button>
            <button className="primary" onClick={() => void answer(a.id, true)}>Approve</button>
          </div>
        </section>
      ))}
    </div>
  );
}
