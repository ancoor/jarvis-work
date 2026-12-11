/**
 * Phone & devices: use JARVIS from a phone while it keeps running on this computer. Three steps, in order: switch access on, publish
 * the port privately with Tailscale, then pair the phone with a one-time code. Paired devices are listed and can be removed.
 */
import { useEffect, useState } from 'react';
import type { Api, RemoteStatus } from '../api.ts';
import { ConfirmButton } from '../components/ConfirmInline.tsx';
import { Switch } from '../components/Connection.tsx';
import { friendlyError } from '../errors.ts';

const errText = (e: unknown): string => friendlyError(e instanceof Error ? e.message : String(e));
const when = (iso: string | null): string => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'never');

export function Devices({ api }: { api: Api }) {
  const [status, setStatus] = useState<RemoteStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pairing, setPairing] = useState<{ code: string; expiresAt: number } | null>(null);
  const [left, setLeft] = useState(0);
  const [copied, setCopied] = useState(false);

  const load = () => { api.remoteStatus().then(setStatus).catch((e) => setError(errText(e))); };
  useEffect(load, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!pairing) return;
    const tick = () => {
      const s = Math.max(0, Math.round((pairing.expiresAt - Date.now()) / 1000));
      setLeft(s);
      if (s === 0) { setPairing(null); load(); }
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [pairing]); // eslint-disable-line react-hooks/exhaustive-deps

  async function toggle(on: boolean) {
    setBusy(true); setError(null);
    try { setStatus(await api.setRemoteAccess(on)); if (!on) setPairing(null); } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  }
  async function makeCode() {
    setBusy(true); setError(null);
    try { const p = await api.newPairingCode(); setPairing({ code: p.code, expiresAt: Date.parse(p.expiresAt) }); } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  }
  async function revoke(id: string) {
    setError(null);
    try { await api.revokeDevice(id); load(); } catch (e) { setError(errText(e)); }
  }

  const port = status?.port ?? 4817;
  const command = `tailscale serve --bg ${port}`;
  const copy = () => { navigator.clipboard?.writeText(command).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1800); }).catch(() => {}); };
  const on = status?.enabled === true;

  return (
    <div className="devices">
      <h1>Phone &amp; devices</h1>
      <p className="muted">Use JARVIS from your phone. It keeps running on this computer, so this computer has to be on. Nothing is opened to the internet: your phone reaches it through Tailscale, a private network that only your own devices join.</p>
      {error && <div className="error" role="alert">{error}</div>}
      {status && !status.webReady && <div className="error" role="alert">The phone version of the app is not built on this computer yet. Run <code>pnpm --filter @jarvis/desktop build:vite</code> and restart JARVIS.</div>}

      <ol className="dv-steps">
        <li className="dv-step">
          <div className="dv-step-head">
            <span className="dv-num" aria-hidden="true">1</span>
            <span className="dv-step-title">Switch on phone access</span>
            <Switch checked={on} label="Phone access" disabled={busy || !status} onChange={(v) => void toggle(v)} />
          </div>
          <p className="muted small">{on ? `On. JARVIS listens for your phone on port ${port}, on this computer only.` : 'Off. Nothing listens for a phone.'}</p>
        </li>
        <li className={`dv-step${on ? '' : ' dim'}`}>
          <div className="dv-step-head"><span className="dv-num" aria-hidden="true">2</span><span className="dv-step-title">Publish it privately with Tailscale</span></div>
          <p className="muted small">Install Tailscale on this computer and on your phone, sign both in to the same account, then run this once in a terminal on this computer. It prints the address to open on your phone (it ends in <code>.ts.net</code>).</p>
          <div className="dv-cmd"><code>{command}</code><button type="button" className="ghost small" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button></div>
        </li>
        <li className={`dv-step${on ? '' : ' dim'}`}>
          <div className="dv-step-head"><span className="dv-num" aria-hidden="true">3</span><span className="dv-step-title">Pair your phone</span></div>
          <p className="muted small">Open that address on your phone, then type the code below. In Safari on iPhone, tap Share, then Add to Home Screen, to get an app icon.</p>
          {pairing ? (
            <div className="dv-code" role="status" aria-label="Pairing code">
              <span className="dv-code-text">{pairing.code}</span>
              <span className="muted small">Works once · runs out in {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</span>
              <button type="button" className="ghost small" disabled={busy} onClick={() => void makeCode()}>New code</button>
            </div>
          ) : (
            <button type="button" className="primary small" disabled={!on || busy} onClick={() => void makeCode()}>Make a pairing code</button>
          )}
        </li>
      </ol>

      <h2>Paired devices</h2>
      {status && status.devices.length === 0 && <p className="muted">No phone is paired yet.</p>}
      <ul className="dv-list">
        {(status?.devices ?? []).map((d) => (
          <li key={d.id} className="dv-dev">
            <div className="dv-dev-text"><span className="dv-dev-name">{d.name}</span><span className="muted small">Paired {when(d.createdAt)} · last used {when(d.lastSeen)}</span></div>
            <ConfirmButton className="ghost small" ariaLabel={`Remove ${d.name}`} message={`Remove ${d.name}? It will have to be paired again to use JARVIS.`} confirmLabel="Remove" onConfirm={() => void revoke(d.id)}>Remove</ConfirmButton>
          </li>
        ))}
      </ul>
      <p className="muted small">A paired phone can do everything the app can, including approving actions. Remove a phone you lose.</p>
    </div>
  );
}
