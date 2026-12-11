/** Shown on a phone or browser that has not been paired with the computer yet: type the code the desktop app shows. */
import { useState } from 'react';
import { Api } from '../api.ts';

const guessName = (): string => {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return 'Android phone';
  return 'Browser';
};

export function PairDevice({ revoked, onPaired }: { revoked: boolean; onPaired: () => void }) {
  const [code, setCode] = useState('');
  const [name, setName] = useState(guessName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = code.replace(/[^A-Za-z0-9]/g, '').length === 8 && name.trim().length > 0;

  async function submit() {
    if (!ready || busy) return;
    setBusy(true); setError(null);
    try { await Api.pair(code, name.trim()); onPaired(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); setBusy(false); }
  }

  return (
    <div className="splash">
      <div className="brand big">JARVIS</div>
      <form className="setup-card" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <h2>{revoked ? 'Pair this device again' : 'Pair this device'}</h2>
        <p className="muted">{revoked ? 'This device was removed on the computer.' : 'This is your JARVIS, running on your computer.'} On the computer, open JARVIS, go to Settings, then Phone &amp; devices, and make a pairing code.</p>
        <label htmlFor="pair-code">Pairing code</label>
        <input id="pair-code" className="pair-code" autoFocus autoCapitalize="characters" autoCorrect="off" spellCheck={false} autoComplete="off" value={code} placeholder="ABCD-EFGH" maxLength={9}
          onChange={(e) => { const v = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8); setCode(v.length > 4 ? `${v.slice(0, 4)}-${v.slice(4)}` : v); }} />
        <label htmlFor="pair-name">Name this device</label>
        <input id="pair-name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        {error && <div className="error" role="alert">{error}</div>}
        <button className="primary" type="submit" disabled={!ready || busy}>{busy ? 'Pairing…' : 'Pair'}</button>
      </form>
    </div>
  );
}
