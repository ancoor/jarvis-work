/**
 * Backup (spec Module 21): all of JARVIS's data lives on this computer, so it can back itself up to a
 * folder you choose (an external drive, a network share or a cloud-synced folder). Backups are
 * encrypted before they are written, kept on a 7 daily / 4 weekly / 6 monthly schedule, and
 * restore-tested into a throwaway database about once a month.
 */
import { useEffect, useState } from 'react';
import { Api, type BackupStatus } from '../api.ts';
import { ConnectionCard, StatusChip, Switch } from '../components/Connection.tsx';
import { Icon } from '../components/Icon.tsx';
import type { Tone } from '../connection-state.ts';
import { friendlyError } from '../errors.ts';

const errText = (e: unknown): string => friendlyError(e instanceof Error ? e.message : String(e));
const when = (iso: string): string => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const size = (b: number): string => (b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);

export function Backup({ api }: { api: Api }) {
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [folder, setFolder] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [recovery, setRecovery] = useState<string | null>(null);

  const load = () => {
    api.backupStatus().then((s) => { setStatus(s); setFolder((f) => f || s.settings.destination || ''); }).catch((e) => setError(errText(e)));
  };
  useEffect(load, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function act(label: string, fn: () => Promise<string | void>) {
    if (busy) return;
    setBusy(label);
    setError(null);
    setMessage(null);
    try {
      const m = await fn();
      if (m) setMessage(m);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
      load();
    }
  }

  const s = status?.settings;
  const newest = (status?.backups ?? []).map((b) => ({ ...b, ms: Date.parse(b.at) })).filter((b) => Number.isFinite(b.ms)).sort((a, b) => b.ms - a.ms)[0];
  const ageDays = newest ? (Date.now() - newest.ms) / 86_400_000 : null;
  const health: { tone: Tone; icon: 'check' | 'alert'; label: string; line: string; needsAction: boolean } =
    !s?.destination ? { tone: 'warning', icon: 'alert', label: 'Not protected', line: 'Choose a folder and JARVIS will keep encrypted copies of your data there.', needsAction: false }
    : s.lastError ? { tone: 'danger', icon: 'alert', label: 'Last backup failed', line: s.lastError, needsAction: true }
    : !newest ? { tone: 'warning', icon: 'alert', label: 'No backup yet', line: 'The folder is set. Make the first backup now.', needsAction: true }
    : ageDays !== null && ageDays > 3 ? { tone: 'warning', icon: 'alert', label: 'Backup is old', line: `The newest backup is from ${when(newest.at)} (${Math.floor(ageDays)} days ago).`, needsAction: true }
    : { tone: 'success', icon: 'check', label: 'Protected', line: `Newest backup: ${when(newest.at)} · ${size(newest.bytes)}. Encrypted before it is written.`, needsAction: false };
  const dirty = folder.trim() !== (s?.destination ?? '');
  return (
    <div className="backup">
      <h1>Backup</h1>
      {error && <div className="error" role="alert">{error}</div>}
      {message && <div className="ok small" role="status">{message}</div>}

      <ConnectionCard label="Backup status" mark={<Icon name="backup" size={20} />} title="Your data" value={health.line} chip={<StatusChip tone={health.tone} icon={health.icon} live>{health.label}</StatusChip>}>
        <div className="cx-label">Where copies go</div>
        <form className="task-add" onSubmit={(e) => { e.preventDefault(); void act('save', async () => { await api.saveBackupSettings({ destination: folder.trim() }); return 'Folder saved.'; }); }}>
          <input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="A folder on an external drive, a network share or a synced folder, e.g. E:\JARVIS-backups" aria-label="Backup folder" />
          <button className={!s?.destination ? 'primary' : 'ghost'} type="submit" disabled={!folder.trim() || !dirty || busy !== null}>Save folder</button>
        </form>
        <div className="bk-row">
          <Switch checked={s?.automatic ?? true} label="Back up automatically" onChange={(on) => void act('auto', () => api.saveBackupSettings({ automatic: on }).then(() => undefined))} />
          <span>Back up automatically when the newest backup is over a day old <span className="muted">(JARVIS must be open)</span></span>
        </div>
        <div className="row-end" style={{ justifyContent: 'flex-start' }}>
          <button className={health.needsAction ? 'primary' : 'ghost'} disabled={!s?.destination || busy !== null} onClick={() => void act('run', async () => { const r = await api.runBackup(); return `Backed up ${size(r.bytes)}${r.pruned.length ? `, removed ${r.pruned.length} old backup${r.pruned.length === 1 ? '' : 's'}` : ''}.`; })}>{busy === 'run' ? 'Backing up…' : 'Back up now'}</button>
          <button className="ghost" disabled={!status?.backups.length || busy !== null} onClick={() => void act('verify', async () => { const v = await api.verifyBackup(); return `Restore test passed: ${v.tables} tables came back from ${v.name}.`; })}>{busy === 'verify' ? 'Testing…' : 'Test a restore'}</button>
        </div>
        {s?.lastVerifiedAt && <div className="muted small">Last restore test: {when(s.lastVerifiedAt)}. JARVIS repeats it about monthly.</div>}
      </ConnectionCard>

      <section>
<h2>Backups</h2>
      {!s?.destination && <div className="muted">Choose a folder to start.</div>}
      {s?.destination && status?.backups.length === 0 && <div className="muted">No backups in that folder yet.</div>}
      <ul className="task-list">
        {status?.backups.map((b) => <li key={b.name} className="task-row"><span className="task-title">{when(b.at)}</span><span className="muted small">{size(b.bytes)}</span></li>)}
      </ul>

      </section>
<section>
<h2>Export your data</h2>
      <p className="muted small">A readable copy that does not need JARVIS: every table as JSON, conversations and notes as Markdown, and your original files. It is not encrypted, so keep it somewhere you trust. API keys and sign-in tokens are never included.</p>
      <button className="ghost" disabled={busy !== null} onClick={() => void act('export', async () => { const r = await api.exportAllData(); return `Exported ${r.conversations} conversations, ${r.notes} notes and ${r.files} files to ${r.folder}${r.missingFiles.length ? ` (${r.missingFiles.length} file${r.missingFiles.length === 1 ? '' : 's'} could not be found)` : ''}.`; })}>{busy === 'export' ? 'Exporting…' : 'Export my data'}</button>

      </section>
<section>
<h2>Recovery key</h2>
      <p className="muted small">If this computer is lost or reset, this key is the only way to open your backups on a new one. Store it somewhere safe and separate from the backups, like a password manager or a printed page.</p>
      {!recovery
        ? <button className="ghost" onClick={() => void act('key', async () => { setRecovery((await api.backupRecoveryKey()).key); })}>Show recovery key</button>
        : <div><pre className="brief-events" aria-label="Recovery key">{recovery}</pre><button className="ghost small" onClick={() => setRecovery(null)}>Hide</button></div>}

      </section>
<section>
<h2>Also recommended</h2>
      <p className="muted small">Turn on BitLocker full-disk encryption (Windows Settings, Privacy and security, Device encryption) so the data on this computer is protected when it is switched off.</p>
</section>
    </div>
  );
}
