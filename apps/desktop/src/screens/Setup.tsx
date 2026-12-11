import { useState } from 'react';
import type { Api } from '../api.ts';
import { friendlyError } from '../errors.ts';

/** First-run owner setup (spec Module 01). One owner per installation. */
export function Setup({ api, onDone }: { api: Api; onDone: () => void }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

  async function submit() {
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.setup(name.trim(), timeZone);
      onDone();
    } catch (e) {
      setError(friendlyError(e instanceof Error ? e.message : String(e)));
      setBusy(false);
    }
  }

  return (
    <div className="splash">
      <div className="brand big">JARVIS</div>
      <div className="setup-card">
        <h2>Welcome</h2>
        <p className="muted">This JARVIS runs on your machine, for you alone. Let's set up your owner profile.</p>
        <label>Your name</label>
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submit()}
          placeholder="e.g. Ancoor"
        />
        <p className="muted small">Time zone: {timeZone} (used for budgets and daily summaries)</p>
        {error && <div className="error" role="alert">{error}</div>}
        <button className="primary" disabled={busy || !name.trim()} onClick={submit}>
          {busy ? 'Setting up…' : 'Get started'}
        </button>
      </div>
    </div>
  );
}
