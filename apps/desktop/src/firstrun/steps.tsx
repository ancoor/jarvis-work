/** The five screens of the first-run flow. Each takes injected deps (see deps.ts, ../boot.ts), so the design preview drives the same components with a fake shell. */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Api } from '../api.ts';
import { createBootMonitor, type BootDeps, type BootView } from '../boot.ts';
import { clock, isSlow, stageRows } from '../boot-progress.ts';
import { ProgressBox } from '../components/ProgressBox.tsx';
import { formatBytes, formatDone } from '../progress.ts';
import { Actions, Card, FailureBlock, Fact, Head, Ic, Notice, StageRow, Timeline } from './parts.tsx';
import { CHECK, DATABASE, DOCKER, DOCKER_FAIL, FOUND, WELCOME, bootFail, checkFail, type FailAction, type FailCopy } from './copy.ts';
import { CHECK_CONTINUE_MS, acceptStart } from './flow.ts';
import { firstFailure, revealDelay, rowLabel, rowValue, rowViews, ROW_ORDER } from './check.ts';
import { createDockerController, screenAnnouncement, timelineFor, type DockerController, type DockerOpts, type DockerView } from './docker.ts';
import { detailsReport } from './report.ts';
import type { FirstRunDeps } from './deps.ts';
import type { CheckRow, DataChoice, ExistingData } from './types.ts';

const ua = () => (typeof navigator === 'undefined' ? undefined : navigator.userAgent);

// ------------------------------------------------------------------ Welcome

export function WelcomeStep({ onStart, guard = true }: { onStart: () => void; guard?: boolean }) {
  const [open, setOpen] = useState(false);
  const mountedAt = useRef(Date.now());
  const repeating = useRef(false);
  useEffect(() => {
    if (!open) return;
    const on = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [open]);
  const primary = useRef<HTMLButtonElement>(null);
  useEffect(() => { primary.current?.focus({ preventScroll: true }); }, []);
  return (
    <main className="fr-main">
      <section className="fr-hero" aria-labelledby="fr-title">
        <svg className="fr-core" viewBox="0 0 96 96" fill="none" aria-hidden="true">
          <defs>
            <radialGradient id="fr-cg" cx="50%" cy="42%" r="55%"><stop offset="0" stopColor="#9fe6f9" /><stop offset=".35" stopColor="#25bce8" /><stop offset="1" stopColor="#25bce8" stopOpacity="0" /></radialGradient>
            <linearGradient id="fr-rg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#48ccf0" /><stop offset="1" stopColor="#5487ff" stopOpacity=".5" /></linearGradient>
          </defs>
          <circle cx="48" cy="48" r="45" stroke="#344b63" strokeOpacity=".55" />
          <path d="M48 3a45 45 0 0143.5 33.5" stroke="url(#fr-rg)" strokeWidth="2" strokeLinecap="round" />
          <path d="M48 93A45 45 0 014.5 59.5" stroke="url(#fr-rg)" strokeWidth="2" strokeLinecap="round" strokeOpacity=".6" />
          <circle cx="48" cy="48" r="38" stroke="#a6b6c8" strokeOpacity=".28" strokeDasharray="1 3.2" />
          <circle cx="48" cy="48" r="30" stroke="#25bce8" strokeOpacity=".4" />
          <path d="M48 18a30 30 0 0125.98 15" stroke="#48ccf0" strokeWidth="1.6" strokeLinecap="round" />
          <circle cx="48" cy="48" r="20" fill="url(#fr-cg)" fillOpacity=".9" />
          <circle cx="48" cy="48" r="8" fill="#eaffff" fillOpacity=".92" />
        </svg>
        <h1 className="fr-word" id="fr-title">JARVIS</h1>
        <p className="fr-tag">{WELCOME.tagline}</p>
        <ul className="fr-promises">
          {WELCOME.chips.map((c, i) => <li key={c} className="fr-promise"><Ic n={(['lock', 'check', 'clock'] as const)[i] ?? 'check'} size={16} />{c}</li>)}
        </ul>
      </section>
      <div className="fr-cta">
        <button ref={primary} type="button" className="fr-btn fr-primary" data-primary="" onKeyDown={(e) => { repeating.current = e.repeat; if (guard && e.repeat && e.key === 'Enter') e.preventDefault(); }} onClick={(e) => { if (!guard || acceptStart({ mountedAt: mountedAt.current, now: Date.now(), trusted: e.nativeEvent.isTrusted, repeat: repeating.current })) onStart(); }}>{WELCOME.primary}</button>
        <div className="fr-disc">
          <button type="button" className="fr-btn fr-quiet" aria-expanded={open} aria-controls="fr-what" onClick={() => setOpen((o) => !o)}>{open ? WELCOME.hide : WELCOME.open} <Ic n="chevron" size={14} className="fr-chev" /></button>
        </div>
        {open && (
          <div className="fr-panel" id="fr-what">
            <ol>{WELCOME.lines.map((l) => <li key={l}>{l}</li>)}</ol>
            <p>{WELCOME.foot}</p>
          </div>
        )}
      </div>
    </main>
  );
}

// ------------------------------------------------------------------ System check

const GENERIC_CHECK_FAIL: FailCopy = { title: 'Something went wrong', cause: "JARVIS couldn't check this PC.", todo: 'Check again. If it keeps happening, copy the details and send them to support.', primary: 'checkAgain' };

export interface CheckProps {
  deps: FirstRunDeps;
  /** Preview only: stay on the check instead of moving on. */
  hold?: boolean | undefined;
  onPassed: () => void;
  onFailedChange: (failed: boolean) => void;
}

export function CheckStep({ deps, hold, onPassed, onFailedChange }: CheckProps) {
  const [attempt, setAttempt] = useState(0);
  const [rows, setRows] = useState<CheckRow[] | null>(null);
  const [shown, setShown] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const timers: ReturnType<typeof setTimeout>[] = [];
    setRows(null); setShown(0); setErr(null);
    deps.systemCheck().then((r) => {
      if (!live) return;
      setRows(r.rows);
      r.rows.forEach((_, i) => {
        const d = revealDelay(i, r.rows.length);
        if (d === 0) setShown(i + 1); else timers.push(setTimeout(() => live && setShown(i + 1), d));
      });
    }).catch((e: unknown) => { if (live) setErr(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; timers.forEach(clearTimeout); };
  }, [attempt]); // eslint-disable-line react-hooks/exhaustive-deps
  const complete = rows !== null && shown >= rows.length;
  const fail = rows && complete ? firstFailure(rows) : null;
  const passed = complete && !fail;
  useEffect(() => {
    if (!passed || hold) return;
    const t = setTimeout(onPassed, CHECK_CONTINUE_MS);
    return () => clearTimeout(t);
  }, [passed, hold]); // eslint-disable-line react-hooks/exhaustive-deps
  const failed = !!fail || err !== null;
  useEffect(() => { onFailedChange(failed); }, [failed]); // eslint-disable-line react-hooks/exhaustive-deps

  const views = rowViews(rows, shown);
  const list = (
    <ul className="fr-stages fr-rows-compact">
      {(rows ?? ROW_ORDER.map((id) => ({ id, label: '', state: 'ok', value: '', failKind: null }) as CheckRow)).map((r, i) => {
        const v = views[i]!;
        const label = rows ? rowLabel(r) : CHECK.labels[r.id];
        const value = v === 'ok' || v === 'failed' ? rowValue(r) : v === 'running' ? CHECK.running : '';
        return <StageRow key={r.id} state={v === 'ok' ? 'done' : v === 'failed' ? 'failed' : v === 'running' ? 'cur' : 'later'} label={label} value={value} sr={`${label}, ${v === 'ok' ? 'ok' : v === 'failed' ? 'failed' : v === 'running' ? 'checking' : 'waiting'}${value && v !== 'waiting' ? `, ${value}` : ''}`} />;
      })}
    </ul>
  );
  const act = (a: FailAction) => { if (a === 'checkAgain' || a === 'retry') setAttempt((n) => n + 1); else if (a === 'closeApp') void deps.closeApp().catch(() => {}); };

  if (err !== null || fail) {
    const copy = fail ? checkFail(fail.kind, { value: fail.row.value }) : GENERIC_CHECK_FAIL;
    const detail = fail ? `${fail.row.label}: ${fail.row.value}` : err;
    return (
      <Card screenKey={`check-fail-${fail?.kind ?? 'error'}-${attempt}`} quiet>
        <FailureBlock copy={copy} detail={detail} report={detailsReport({ step: 'check', kind: fail?.kind ?? 'error', detail, platform: 'check', userAgent: ua() })} onAction={act} onCopy={deps.copyText} extra={list} />
      </Card>
    );
  }
  return (
    <Card screenKey="check">
      <Head icon="monitor" title={CHECK.title} lead={CHECK.lead} />
      {list}
    </Card>
  );
}

// ------------------------------------------------------------------ Found your JARVIS data

export interface FoundProps {
  deps: Pick<FirstRunDeps, 'chooseData'>;
  existing: Pick<ExistingData, 'sourcePath'>;
  /** Called once the choice is stored in the shell's marker. */
  onChosen: (choice: DataChoice) => void;
}

export function FoundStep({ deps, existing, onChosen }: FoundProps) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const choose = (choice: DataChoice) => {
    if (busy) return;
    setBusy(true); setErr(false);
    deps.chooseData(choice).then(
      () => { if (alive.current) onChosen(choice); },
      () => { if (alive.current) { setBusy(false); setErr(true); } },
    );
  };
  return (
    <Card screenKey="found" foot={FOUND.foot}>
      <Head icon="db" title={FOUND.title} lead={FOUND.lead} />
      <ul className="fr-facts">
        {existing.sourcePath && <Fact icon="folder" mono head={FOUND.foundIn} body={existing.sourcePath} />}
        <Fact icon="check" head={FOUND.safe.head} body={FOUND.safe.body} />
        <Fact icon="plus" head={FOUND.fresh.head} body={FOUND.fresh.body} />
      </ul>
      {err && <p className="fr-step-note" role="alert">{FOUND.saveFailed}</p>}
      <Actions primary={{ label: FOUND.primary, onClick: () => choose('adopt'), disabled: busy, id: 'adopt' }} quiet={{ label: FOUND.quiet, onClick: () => choose('fresh'), id: 'fresh' }} />
    </Card>
  );
}

// ------------------------------------------------------------------ Docker

export function useDocker(deps: FirstRunDeps, opts: DockerOpts): { view: DockerView; ctl: DockerController } {
  const ctl = useMemo(() => createDockerController(deps, opts), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [view, setView] = useState<DockerView>(ctl.get());
  useEffect(() => {
    const off = ctl.subscribe(() => setView(ctl.get()));
    ctl.start();
    return () => { off(); ctl.stop(); };
  }, [ctl]);
  return { view, ctl };
}

export interface DockerProps {
  deps: FirstRunDeps;
  onDone: () => void;
  onFailedChange: (failed: boolean) => void;
  announce: (text: string) => void;
  initial?: DockerOpts['initial'];
}

export function DockerStep({ deps, onDone, onFailedChange, announce, initial }: DockerProps) {
  const { view, ctl } = useDocker(deps, { onDone, ...(initial ? { initial } : {}) });
  const s = view.screen;
  const win = view.platform !== 'macos';
  const platformKey = win ? 'windows' : 'macos';
  useEffect(() => { onFailedChange(s.kind === 'fail'); }, [s.kind]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = screenAnnouncement(s); if (t) announce(t); }, [s.kind, s.kind === 'restart' ? s.later : false]); // eslint-disable-line react-hooks/exhaustive-deps

  const timeline = timelineFor(s);
  const tl = timeline && <Timeline states={timeline} steps={DOCKER.steps} />;

  switch (s.kind) {
    case 'skip': return null;
    case 'detecting':
      if (!view.detectingShown) return null;
      return <Card screenKey="detecting" cls="fr-detect"><Head icon="stack" title={DOCKER.detecting} lead={DOCKER.detectingLead} /></Card>;
    case 'consent': {
      const c = DOCKER.consent;
      return (
        <Card screenKey="consent" foot={view.totalBytes ? DOCKER.sizeKnown(formatBytes(view.totalBytes)) : DOCKER.sizeUnknown}>
          <Head icon="stack" title={c.title} lead={c.lead} />
          <ul className="fr-facts">
            <Fact icon="check" head={c.free.head} body={c.free.body} />
            <Fact icon="shield" info head={c.permission[platformKey].head} body={c.permission[platformKey].body} />
            {win && <Fact icon="power" head={c.restart.head} body={c.restart.body} />}
          </ul>
          <Actions primary={{ label: c.primary, onClick: ctl.install, id: 'install' }} quiet={{ label: c.quiet, onClick: ctl.chooseSelfInstall, id: 'selfInstall' }} />
        </Card>
      );
    }
    case 'downloading': {
      const known = s.totalBytes !== null && s.totalBytes > 0;
      return (
        <Card screenKey="downloading">
          <Head icon="stack" title={DOCKER.downloading.title} />
          {tl}
          <ProgressBox
            label={DOCKER.downloading.box} status="running"
            value={known ? { kind: 'percent', percent: (s.receivedBytes / s.totalBytes!) * 100 } : { kind: 'unknown', elapsedS: view.inScreenS }}
            detail={known ? formatDone(s.receivedBytes, s.totalBytes!) : s.receivedBytes > 0 ? `${formatBytes(s.receivedBytes)} downloaded` : undefined}
            etaS={s.etaS}
            onCancel={ctl.cancel}
          />
          <p className="fr-foot left">{DOCKER.downloading.foot}</p>
        </Card>
      );
    }
    case 'installing': {
      const n = DOCKER.installing.notice[platformKey];
      return (
        <Card screenKey="installing">
          <Head icon="stack" title={DOCKER.installing.title} />
          {tl}
          <Notice head={n.head} body={n.body} />
          <ProgressBox label={DOCKER.installing.box} status="running" value={{ kind: 'unknown', elapsedS: view.inScreenS }} detail={DOCKER.installing.meta} hideFigure />
        </Card>
      );
    }
    case 'restart': {
      const r = DOCKER.restart;
      if (s.later) {
        return (
          <Card screenKey="restart-later">
            <Head icon="power" tone="ok" title={r.deferred.title} lead={r.deferred.lead} />
            <Actions primary={{ label: r.primary, onClick: ctl.restartNow, id: 'restartNow' }} quiet={{ label: r.deferred.quiet, onClick: ctl.closeApp, id: 'closeApp' }} />
          </Card>
        );
      }
      const going = s.secondsLeft !== null;
      return (
        <Card screenKey="restart" foot={r.foot}>
          <Head icon="power" tone="ok" title={r.title} lead={win ? r.lead : r.leadMac} />
          {tl}
          <Actions
            primary={{ label: going ? (s.secondsLeft! > 0 ? `Restarting in ${s.secondsLeft} s` : 'Restarting') : r.primary, onClick: ctl.restartNow, disabled: going, id: 'restartNow' }}
            quiet={going ? undefined : { label: r.quiet, onClick: ctl.later, id: 'later' }}
          />
        </Card>
      );
    }
    case 'waiting': {
      const lead = s.installedOnly ? DOCKER.installedNotRunning.lead : DOCKER.starting.lead;
      return (
        <Card screenKey="waiting">
          <Head icon="stack" title={DOCKER.starting.title} lead={lead} />
          {tl}
          <ProgressBox label={DOCKER.starting.box} status="running" value={{ kind: 'unknown', elapsedS: view.inScreenS }} detail={`Still working (${clock(view.inScreenS * 1000)})`} hideFigure />
        </Card>
      );
    }
    case 'selfInstall': {
      const c = DOCKER.selfInstall;
      return (
        <Card screenKey="selfInstall">
          <Head icon="stack" title={c.title} lead={c.lead} />
          <Actions primary={{ label: c.primary, onClick: ctl.openPage, id: 'openPage' }} quiet={view.platform === 'other' ? undefined : { label: c.quiet, onClick: ctl.useAutomatic, id: 'useAutomatic' }} />
        </Card>
      );
    }
    case 'fail': {
      const copy = DOCKER_FAIL[s.failKind];
      const act = (a: FailAction) => {
        if (a === 'retry') ctl.tryAgain();
        else if (a === 'selfInstall' || a === 'openPage') ctl.chooseSelfInstall();
        else if (a === 'restartNow') ctl.restartNow();
        else if (a === 'closeApp') ctl.closeApp();
      };
      return (
        <Card screenKey={`fail-${s.failKind}`} quiet>
          <FailureBlock copy={copy} detail={s.detail} report={detailsReport({ step: 'docker', kind: s.failKind, detail: s.detail, platform: view.platform, userAgent: ua() })} onAction={act} onCopy={deps.copyText} canSelfInstall={view.platform !== 'other'} />
        </Card>
      );
    }
  }
}

// ------------------------------------------------------------------ Database setup and Ready

export interface DatabaseProps {
  bootDeps: BootDeps;
  resumed: boolean;
  onReady: (api: Api, needsSetup: boolean) => void;
  onFailedChange: (failed: boolean) => void;
  copyText: (text: string) => Promise<void>;
  announce: (text: string) => void;
  /** The earlier answer to "Found your JARVIS data": `adopt` opens that data, so the step says so. */
  data?: DataChoice | null | undefined;
  /** Stores `fresh` in the marker. Called by the data-login failure's primary, before the boot is retried. */
  onStartFresh?: (() => Promise<void>) | undefined;
}

export function DatabaseStep({ bootDeps, resumed, onReady, onFailedChange, copyText, announce, data, onStartFresh }: DatabaseProps) {
  const adopted = data === 'adopt';
  const title = adopted ? DATABASE.titleAdopted : DATABASE.title;
  const [view, setView] = useState<BootView>({ kind: 'booting', stage: 'checking', stageElapsedMs: 0, pct: 0 });
  const [startErr, setStartErr] = useState<string | null>(null);
  const monitor = useMemo(() => createBootMonitor(bootDeps), []); // eslint-disable-line react-hooks/exhaustive-deps
  const started = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const start = () => { setStartErr(null); bootDeps.retry().catch((e: unknown) => { if (alive.current) setStartErr(e instanceof Error ? e.message : String(e)); }); };
  useEffect(() => {
    const off = monitor.subscribe(() => setView(monitor.get()));
    monitor.start();
    // The shell does not boot an installed copy by itself while first-run is open: this starts it (a no-op when it is already running).
    if (!started.current) { started.current = true; start(); }
    return () => { off(); monitor.stop(); };
  }, [monitor]); // eslint-disable-line react-hooks/exhaustive-deps
  const ready = view.kind === 'ready';
  useEffect(() => { if (view.kind === 'ready') onReady(view.api, view.needsSetup); }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps
  const failed = view.kind === 'failed' || startErr !== null;
  useEffect(() => { onFailedChange(failed); }, [failed]); // eslint-disable-line react-hooks/exhaustive-deps
  const t0 = useRef(Date.now());
  useEffect(() => { if (!failed) announce(ready ? DATABASE.ready : title); }, [ready, failed]); // eslint-disable-line react-hooks/exhaustive-deps

  if (view.kind === 'failed' || startErr !== null) {
    const kind = view.kind === 'failed' ? view.failKind : 'internal';
    const detail = view.kind === 'failed' ? view.detail : startErr;
    const again = () => { if (view.kind === 'failed') monitor.retry(); else start(); };
    const act = (a: FailAction) => {
      if (a === 'retry') again();
      else if (a === 'startFresh') {
        // Store the choice first so the retried boot makes a new database; if that cannot be stored, show why instead of retrying into the same failure.
        void (onStartFresh ?? (async () => {}))().then(() => { if (alive.current) again(); }, (e: unknown) => { if (alive.current) setStartErr(e instanceof Error ? e.message : String(e)); });
      }
    };
    return (
      <Card screenKey={`db-fail-${kind}`} quiet>
        <FailureBlock copy={bootFail(kind)} detail={detail} report={detailsReport({ step: 'database', kind, detail, userAgent: ua() })} onAction={act} onCopy={copyText} />
      </Card>
    );
  }

  const stage = view.kind === 'ready' ? 'ready' : view.stage;
  const pct = view.pct;
  const elapsed = view.kind === 'booting' ? view.stageElapsedMs : 0;
  const slow = view.kind === 'booting' && view.stage !== 'checking' && (isSlow(view.stage, elapsed) || Date.now() - t0.current > 60_000);
  const rows = stageRows(stage, null).filter((r) => r.id !== 'ready');
  return (
    <Card screenKey="db">
      <Head icon="db" title={title} />
      {adopted && !ready ? <p className="fr-step-note">{DATABASE.adopted}</p> : resumed && !ready && <p className="fr-step-note">{DATABASE.resumed}</p>}
      <ProgressBox label={DATABASE.box[stage]} status={ready ? 'done' : 'running'} value={{ kind: 'estimate', percent: pct }} />
      {slow && <p className="fr-step-note" role="status">{DATABASE.slow(clock(elapsed))}</p>}
      <ul className="fr-stages">
        {rows.map((r) => (
          <StageRow key={r.id} state={r.state === 'done' ? 'done' : r.state === 'current' ? 'cur' : 'later'} label={DATABASE.rows[r.id as 'docker' | 'database' | 'engine']} value={r.state === 'current' && elapsed > 0 ? clock(elapsed) : undefined} sr={r.sr} />
        ))}
      </ul>
    </Card>
  );
}
