/**
 * Settings: Connections, Models, Usage and Backup in one place (they were four rows in the sidebar). A list on the left and the chosen
 * section on the right; on a phone the list is the first screen and a section opens with a Back row.
 */
import type { Api } from '../api.ts';
import { Icon } from '../components/Icon.tsx';
import { SETTINGS_TABS, type Tab } from '../nav.ts';
import { PHONE, useMedia } from '../use-media.ts';
import { Backup } from './Backup.tsx';
import { Devices } from './Devices.tsx';
import { Connections } from './Connections.tsx';
import { Providers } from './Providers.tsx';
import { Usage } from './Usage.tsx';
import type { ActiveModelStore } from '../use-active-model.ts';

export function Settings({ api, active, tab, onTab, workspaceId, workspaceName, onOpenRepositories, onAddRepository, attention = {} }: {
  api: Api; /** The one active model, shared with the chip. */ active?: ActiveModelStore | undefined; tab: Tab | undefined; onTab: (t: Tab | undefined) => void; workspaceId?: string | undefined; workspaceName?: string | undefined;
  onOpenRepositories?: () => void; onAddRepository?: () => void;
  /** Why a section needs a look, by section: shown as an amber dot with the reason as its name. */
  attention?: Partial<Record<Tab, string>>;
}) {
  const phone = useMedia(PHONE);
  const known = SETTINGS_TABS.some((t) => t.id === tab);
  const current: Tab | undefined = known ? tab : phone ? undefined : 'connections';
  const list = (
    <nav className="set-list" aria-label="Settings sections">
      {SETTINGS_TABS.filter((t) => !(api.remote && t.id === 'devices')).map((t) => (
        <button key={t.id} type="button" className={`set-item${current === t.id ? ' on' : ''}`} aria-current={current === t.id ? 'page' : undefined} onClick={() => onTab(t.id)}>
          <span className="set-text"><span className="set-label">{t.label}</span><span className="set-blurb">{t.blurb}</span></span>
          {attention[t.id] && <span className="set-dot" role="img" aria-label={attention[t.id]} title={attention[t.id]} />}
          <Icon name="chevron" size={16} />
        </button>
      ))}
    </nav>
  );
  return (
    <div className={`settings${current ? ' has-pane' : ''}`}>
      {(!phone || !current) && (
        <aside className="set-side">
          {phone && <h1 className="set-title">Settings</h1>}
          {!phone && <div className="set-title" aria-hidden="true">Settings</div>}
          {list}
        </aside>
      )}
      {current && (
        <section className="set-pane" aria-label={SETTINGS_TABS.find((t) => t.id === current)?.label}>
          {phone && <button type="button" className="ghost small set-back" onClick={() => onTab(undefined)}><span className="set-back-ico" aria-hidden="true"><Icon name="chevron" size={16} /></span>Settings</button>}
          {current === 'connections' && <Connections api={api} workspaceId={workspaceId} workspaceName={workspaceName} {...(onOpenRepositories ? { onOpenRepositories } : {})} {...(onAddRepository ? { onAddRepository } : {})} />}
          {current === 'providers' && <Providers api={api} {...(active ? { active } : {})} />}
          {current === 'usage' && <Usage api={api} />}
          {current === 'backup' && <Backup api={api} />}
          {current === 'devices' && <Devices api={api} />}
        </section>
      )}
    </div>
  );
}
