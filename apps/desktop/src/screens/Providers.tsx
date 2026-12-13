import { useEffect, useState } from 'react';
import type { Api, CatalogEntry, Connection, WebSearchStatus } from '../api.ts';
import { AccountRow, ConnectionCard, StatusChip, Switch } from '../components/Connection.tsx';
import { ConfirmInline, useConfirm } from '../components/ConfirmInline.tsx';
import { Icon } from '../components/Icon.tsx';
import { RowMenu, type MenuItem } from '../components/RowMenu.tsx';
import { initials, type Tone } from '../connection-state.ts';
import { friendlyError } from '../errors.ts';
import { ActiveModelCard } from '../components/ActiveModelControl.tsx';
import type { ActiveModelStore } from '../use-active-model.ts';

const errText = (e: unknown): string => friendlyError(e instanceof Error ? e.message : String(e));

const BILLING_TEXT: Record<string, string> = { free: 'Free', paid: 'Paid', self_hosted: 'Self-hosted' };
const WHERE_TEXT: Record<string, string> = { local_machine: 'On this computer', cloud_provider: 'Cloud', self_hosted_remote: 'Your own server' };
/** "google-gemini" is "Google Gemini". */
export const providerName = (id: string): string => id.split(/[-_]/).filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' ');

type State = { text: string; tone: Tone; icon: 'check' | 'alert' | 'slash' };
/** One word for how a connection is doing. */
export function connectionState(c: Pick<Connection, 'enabled' | 'healthy' | 'quotaExhausted'>): State {
  if (!c.enabled) return { text: 'Paused', tone: 'neutral', icon: 'slash' };
  if (c.quotaExhausted) return { text: 'Quota used up', tone: 'warning', icon: 'alert' };
  if (!c.healthy) return { text: 'Needs a check', tone: 'warning', icon: 'alert' };
  return { text: 'Working', tone: 'success', icon: 'check' };
}

/** Settings > Models: which AI models JARVIS may use (spec 5.2). */
export function Providers({ api, active }: { api: Api; /** The one active model (the same state the chip shows). */ active?: ActiveModelStore }) {
  const [catalog, setCatalog] = useState<CatalogEntry[]>([]);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [choosing, setChoosing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const confirm = useConfirm();
  // Why the last validation failed (e.g. reachable but no API credit), per connection.
  const [healthNote, setHealthNote] = useState<Record<string, string>>({});

  async function refresh() {
    const [cat, conns] = await Promise.all([api.catalog(), api.connections()]);
    setCatalog(cat);
    setConnections(conns);
  }
  useEffect(() => {
    refresh().catch(() => {});
  }, [api]);

  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try { await fn(); await refresh(); active?.refresh(); } catch (e) { setError(errText(e)); }
  };

  async function validate(id: string) {
    setBusyId(id);
    try {
      const r = await api.validateConnection(id);
      setHealthNote((n) => ({ ...n, [id]: r.health.ok ? '' : r.health.message ?? 'The check failed.' }));
      await refresh();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusyId(null);
    }
  }

  const bad = connections.filter((c) => c.enabled && (!c.healthy || c.quotaExhausted)).length;
  const chip: { tone: Tone; label: string; icon: 'check' | 'alert' | 'slash' | 'plus' } =
    connections.length === 0 ? { tone: 'neutral', label: 'None yet', icon: 'plus' }
    : bad > 0 ? { tone: 'warning', label: bad === 1 ? '1 needs a check' : `${bad} need a check`, icon: 'alert' }
    : connections.every((c) => !c.enabled) ? { tone: 'neutral', label: 'Paused', icon: 'slash' }
    : { tone: 'success', label: 'All working', icon: 'check' };

  return (
    <div className="providers">
      <h1>Models</h1>
      <p className="muted">Which AI models JARVIS may use, and when. Spending limits are in Usage.</p>
      {error && <div className="error" role="alert">{error}</div>}

      {active && <ActiveModelCard store={active} />}

      <ConnectionCard
        label="Model connections"
        mark={<Icon name="providers" size={20} />}
        title="Connections"
        value="Accounts and local models JARVIS can use."
        chip={<StatusChip tone={chip.tone} icon={chip.icon} live>{chip.label}</StatusChip>}
      >
        {connections.length === 0 ? (
          <div className="cx-empty">
            <p>No model is connected yet. Add one so JARVIS can answer: a local model stays on your computer, a cloud one needs an account.</p>
            <button type="button" className="primary" onClick={() => setAdding(true)}>Add a connection</button>
          </div>
        ) : (
          <>
            <ul className="cx-accts">
              {connections.map((c) => {
                const st = connectionState(c);
                const stuck = c.enabled && st.tone === 'warning';
                const items: MenuItem[] = [
                  { id: 'check', label: 'Check the connection', onSelect: () => void validate(c.id) },
                  ...(c.models.length > 1 ? [{ id: 'model', label: 'Choose the default model', onSelect: () => setChoosing(c.id) }] : []),
                  { id: 'remove', label: 'Remove connection', danger: true, divider: true, onSelect: () => confirm.ask(c.id) },
                ];
                const note = healthNote[c.id];
                const panel = confirm.asking === c.id ? (
                  <ConfirmInline label={`Remove ${c.label}`} message={<>Remove {c.label}? JARVIS will stop using it. You can add it again.</>} onCancel={confirm.clear} onConfirm={() => { confirm.clear(); void act(() => api.deleteConnection(c.id)); }} />
                ) : choosing === c.id ? (
                  <div className="cx-panel">
                    <label className="cx-token-field">
                      <span>Default model for {c.label}</span>
                      <select value={c.preferredModelId ?? ''} onChange={(e) => { void act(() => api.updateConnection(c.id, { preferredModelId: e.target.value || null })); }} aria-label={`Default model for ${c.label}`}>
                        <option value="">Automatic (first capable)</option>
                        {c.models.map((m) => <option key={m.modelId} value={m.modelId}>{m.modelId}</option>)}
                      </select>
                    </label>
                    <span className="cx-panel-actions"><button type="button" className="ghost small" onClick={() => setChoosing(null)}>Done</button></span>
                  </div>
                ) : note ? (
                  <div className="cx-panel cx-failed" role="alert"><span className="cx-wait-text"><Icon name="alert" size={14} />{note}</span></div>
                ) : null;
                return (
                  <AccountRow
                    key={c.id}
                    initials={initials(c.label)}
                    ring="other"
                    primary={c.label}
                    state={<span className={`cx-state ${st.tone}`}><Icon name={st.icon} size={14} />{st.text}</span>}
                    meta={[providerName(c.providerId), BILLING_TEXT[c.billing] ?? c.billing, WHERE_TEXT[c.locality] ?? c.locality, c.models.length > 0 ? `${c.models.length} model${c.models.length === 1 ? '' : 's'}` : null, c.preferredModelId ? `default ${c.preferredModelId}` : null].filter(Boolean).join(' · ')}
                    dim={!c.enabled}
                    action={stuck ? <button type="button" className="primary" disabled={busyId === c.id} onClick={() => void validate(c.id)}>{busyId === c.id ? 'Checking…' : 'Check connection'}</button> : undefined}
                    controls={
                      <>
                        <Switch checked={c.enabled} label={`Allow JARVIS to use ${c.label}`} onChange={(on) => void act(() => api.updateConnection(c.id, { enabled: on }))} />
                        <RowMenu label={`More actions for ${c.label}`} items={items} />
                      </>
                    }
                    panel={panel}
                  />
                );
              })}
            </ul>
            <button type="button" className="ghost cx-add" onClick={() => setAdding(true)}><Icon name="plus" size={14} /> Add connection</button>
          </>
        )}
      </ConnectionCard>

      <WebSearchCard api={api} />

      {adding && <AddConnection api={api} catalog={catalog} onClose={() => setAdding(false)} onAdded={async () => { setAdding(false); await refresh(); }} />}
    </div>
  );
}

/** The web search key used by research and other web lookups: one password field, saved encrypted. Only the search terms are ever sent to the search service. */
export function WebSearchCard({ api }: { api: Api }) {
  const [status, setStatus] = useState<WebSearchStatus | null>(null);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { let live = true; api.webSearchStatus().then((s) => { if (live) setStatus(s); }).catch((e) => { if (live) setError(errText(e)); }); return () => { live = false; }; }, [api]);
  async function run(fn: () => Promise<WebSearchStatus>, done?: () => void): Promise<void> {
    setBusy(true); setError(null);
    try { setStatus(await fn()); done?.(); } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  }
  const set = status?.configured === true;
  return (
    <ConnectionCard
      label="Web search key"
      mark={<Icon name="globe" size={20} />}
      title="Web search key"
      value="Lets JARVIS search the web for research and other lookups. Only the search terms are sent, nothing about you."
      chip={<StatusChip tone={set ? 'success' : 'neutral'} icon={set ? 'check' : 'slash'} live>{set ? 'Set up' : 'Not set up'}</StatusChip>}
    >
      <div className="cx-panel">
        <label className="cx-token-field">
          <span>{set ? 'Replace the saved key' : 'Search key (Brave Search)'}</span>
          <input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={set ? 'A key is saved' : 'Stored encrypted on this computer'} autoComplete="off" aria-label="Web search key" />
        </label>
        <span className="cx-panel-actions">
          <button type="button" disabled={busy || key.trim().length < 8} onClick={() => void run(() => api.setWebSearchKey(key.trim()), () => setKey(''))}>{busy ? 'Saving…' : 'Save'}</button>
          {status?.source === 'setting' && <button type="button" className="ghost small" disabled={busy} onClick={() => void run(() => api.removeWebSearchKey())}>Remove key</button>}
        </span>
      </div>
      {status?.source === 'env' && <p className="muted">A key from this computer's settings is in use.</p>}
      {error && <div className="error" role="alert">{error}</div>}
    </ConnectionCard>
  );
}

const BILLINGS = ['free', 'paid', 'self_hosted'] as const;

export function AddConnection({ api, catalog, onClose, onAdded }: { api: Api; catalog: CatalogEntry[]; onClose: () => void; onAdded: () => void }) {
  const [providerId, setProviderId] = useState(catalog[0]?.providerId ?? '');
  const [label, setLabel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [billing, setBilling] = useState<(typeof BILLINGS)[number]>('free');
  const [baseUrl, setBaseUrl] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const entry = catalog.find((c) => c.providerId === providerId);
  const isCli = entry?.adapter === 'claude_code'; // your own signed-in Claude Code (ADR-0010)
  const isLocal = entry?.adapter === 'ollama' || /local|127\.0\.0\.1|localhost/.test(entry?.defaultBaseUrl ?? '');

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await api.addConnection({
        providerId,
        label: label.trim() || entry?.displayName || providerId,
        connectionType: isLocal ? 'local_endpoint' : isCli ? 'oauth_product' : 'api',
        locality: isLocal ? 'local_machine' : 'cloud_provider',
        billing: isCli ? 'paid' : billing,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        ...(baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}),
      });
      onAdded();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>Add connection</h2>
        <label>Provider</label>
        <select value={providerId} onChange={(e) => setProviderId(e.target.value)}>
          {catalog.map((c) => (
            <option key={c.providerId} value={c.providerId}>{c.displayName}</option>
          ))}
        </select>

        <label>Label</label>
        <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={`${entry?.displayName ?? ''} account 1`} />

        {!isCli && <label>Billing</label>}
        {!isCli && <select value={billing} onChange={(e) => setBilling(e.target.value as (typeof BILLINGS)[number])}>
          {BILLINGS.map((b) => (
            <option key={b} value={b}>{b}</option>
          ))}
        </select>}

        {isCli && <p className="muted small">Uses the Claude Code you already have installed and signed in on this computer, so chats count against your Claude subscription. JARVIS never sees your login; it runs the <code>claude</code> program with tools switched off. Counts as Paid Mode.</p>}
        {!isLocal && !isCli && (
          <>
            <label>API key</label>
            <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="Stored encrypted in your OS keychain" autoComplete="off" />
          </>
        )}

        <label>Endpoint URL {isLocal ? '' : '(optional)'}</label>
        <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder={entry?.defaultBaseUrl ?? ''} />

        {entry?.sameProviderAccountFallback === 'prohibited' && (
          <p className="muted small">Note: this provider's terms don't allow routing around its limits, so Free Mode won't switch between two {entry.displayName} accounts. Assign each account to a different workspace instead.</p>
        )}
        {error && <div className="error">{error}</div>}
        <div className="row-end">
          <button className="ghost" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={busy} onClick={() => void submit()}>{busy ? 'Adding…' : 'Add'}</button>
        </div>
      </div>
    </div>
  );
}
