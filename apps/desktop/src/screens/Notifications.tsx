/**
 * Notifications (spec Module 15): reminders and status from JARVIS. They only inform. An action waiting for
 * approval stays in Approvals until you answer it; ignoring a notification never approves anything.
 */
import { useEffect, useState } from 'react';
import { Api } from '../api.ts';
import { Switch } from '../components/Connection.tsx';
import { RowMenu } from '../components/RowMenu.tsx';
import { friendlyError } from '../errors.ts';
import type { Notice } from '../notifications-view.ts';

const errText = (e: unknown): string => friendlyError(e instanceof Error ? e.message : String(e));
const when = (iso: string): string => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

export function Notifications({ api, workspaceId, go, refresh, embedded = false }: { api: Api; /** The workspace the owner is in: only its updates (and the ones for every workspace) are shown. */ workspaceId: string; go: (screen: never) => void; refresh: () => void; /** Inside the Inbox: a section under its heading, with no page title of its own. */ embedded?: boolean }) {
  const [items, setItems] = useState<Notice[]>([]);
  const [quiet, setQuiet] = useState<{ enabled: boolean; start: string; end: string } | null>(null);
  const [calendar, setCalendar] = useState<boolean | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [perm, setPerm] = useState<string>(typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);

  const load = () => { api.notifications(workspaceId).then((r) => { setItems(r.items); if (r.quiet) setQuiet(r.quiet); setCalendar(r.calendarChanges); }).catch((e) => setError(errText(e))); };
  useEffect(() => { setItems([]); load(); }, [workspaceId]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = (fn: () => Promise<unknown>) => { setError(null); fn().then(() => { load(); refresh(); }).catch((e) => setError(errText(e))); };
  const saveQuiet = (q: { enabled: boolean; start: string; end: string }) => { setQuiet(q); run(() => api.saveQuietHours(q)); };

  return (
    <div className={embedded ? 'notifications embedded' : 'notifications'}>
      {embedded ? <h2 className="inbox-h">Updates</h2> : <h1>Notifications</h1>}
      {!embedded && <p className="muted">Reminders for tasks, waiting approvals, backups and finished development tasks. They only inform: nothing is ever approved by ignoring one. Pop-ups appear while JARVIS is open.</p>}
      {error && <div className="error" role="alert">{error}</div>}

      <div className="row-end" style={{ justifyContent: 'flex-start', gap: 8 }}>
        <button className="ghost" disabled={items.every((i) => i.readAt)} onClick={() => run(() => api.markNotificationsRead('all', workspaceId))}>Mark all read</button>
      </div>

      {items.length === 0 && <div className="muted">Nothing yet.</div>}
      <section>
      <ul className="task-list nt-list">
        {items.map((n) => (
          <li key={n.id} className={`nt-row${n.readAt ? ' read' : ''}`}>
            <button type="button" className="nt-main" disabled={!n.screen} onClick={() => { if (!n.screen) return; run(() => api.markNotificationsRead([n.id], workspaceId)); go(n.screen as never); }} aria-label={`${n.readAt ? '' : 'Unread: '}${n.title}${n.screen ? '. Open' : ''}`}>
              <span className="nt-dot" aria-hidden="true" />
              <span className="nt-text"><span className="nt-title">{n.title}</span>{n.body && <span className="task-meta">{n.body}</span>}</span>
              <span className="muted small nt-when">{when(n.createdAt)}</span>
            </button>
            <RowMenu label={`More for ${n.title}`} items={[...(n.readAt ? [] : [{ id: 'read', label: 'Mark as read', onSelect: () => run(() => api.markNotificationsRead([n.id], workspaceId)) }]), { id: 'dismiss', label: 'Dismiss', onSelect: () => run(() => api.deleteNotification(n.id)) }]} />
          </li>
        ))}
      </ul>
      <details className="nt-settings">
        <summary>Pop-up settings</summary>
        <div className="nt-settings-body">
          {calendar !== undefined && (
            <div className="bk-row">
              <Switch checked={calendar} label="Tell me when my calendar changes" onChange={(on) => { setCalendar(on); run(() => api.setCalendarChanges(on)); }} />
              <span>Tell me when my calendar changes <span className="muted">(a new, moved, renamed or cancelled meeting)</span></span>
            </div>
          )}
          {perm === 'default' && <button className="ghost" onClick={() => void Notification.requestPermission().then(setPerm)}>Allow desktop pop-ups</button>}
          {perm === 'denied' && <span className="muted small">Desktop pop-ups are blocked in Windows settings for this app.</span>}
          {perm === 'granted' && <span className="muted small">Desktop pop-ups are on.</span>}
          {quiet && (
            <div className="quiet small">
              <label><input type="checkbox" checked={quiet.enabled} onChange={(e) => saveQuiet({ ...quiet, enabled: e.target.checked })} /> Quiet hours: no pop-ups from </label>
              <input type="time" value={quiet.start} aria-label="Quiet hours start" onChange={(e) => e.target.value && saveQuiet({ ...quiet, start: e.target.value })} /> to <input type="time" value={quiet.end} aria-label="Quiet hours end" onChange={(e) => e.target.value && saveQuiet({ ...quiet, end: e.target.value })} />
              <span className="muted"> (notices still arrive here)</span>
            </div>
          )}
        </div>
      </details>
      </section>
    </div>
  );
}
