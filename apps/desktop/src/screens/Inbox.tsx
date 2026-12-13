/** Inbox: what needs your yes (approvals) on top, never hidden, then the updates feed. One place instead of two sidebar rows. */
import { Approvals } from './Approvals.tsx';
import { Notifications } from './Notifications.tsx';
import type { Api, ToolApproval } from '../api.ts';

export function Inbox({ api, workspaceId, approvals, refreshApprovals, go, refreshNotices }: { api: Api; workspaceId: string; approvals: ToolApproval[]; refreshApprovals: () => void; go: (screen: never) => void; refreshNotices: () => void }) {
  return (
    <div className="inbox">
      <h1>Inbox</h1>
      <p className="muted">JARVIS asks before it sends, posts or changes anything. Those requests come first; updates are below. If you do nothing, it does nothing.</p>
      {approvals.length > 0 && <Approvals api={api} items={approvals} refresh={refreshApprovals} embedded />}
      <Notifications api={api} workspaceId={workspaceId} go={go} refresh={refreshNotices} embedded />
    </div>
  );
}
