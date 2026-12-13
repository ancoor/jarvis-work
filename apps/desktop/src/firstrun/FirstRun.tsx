/** The first-run flow: Welcome, System check, Docker, Database, Ready, then it hands the connected API to the app. */
import { useEffect, useRef, useState } from 'react';
import type { Api } from '../api.ts';
import type { BootDeps } from '../boot.ts';
import { Shell } from './parts.tsx';
import { CheckStep, DatabaseStep, DockerStep, FoundStep, WelcomeStep } from './steps.tsx';
import { READY_FADE_MS, READY_HOLD_MS, advance, persistFor, shouldAskData, type FlowStep } from './flow.ts';
import type { DockerLocal } from './docker.ts';
import type { FirstRunDeps } from './deps.ts';
import type { DataChoice, ExistingData } from './types.ts';

export interface FirstRunProps {
  deps: FirstRunDeps;
  bootDeps: BootDeps;
  initialStep: FlowStep;
  /** The marker said this is a continued set-up (shows the "Picking up where we left off" line). */
  resumed: boolean;
  /** Called after the Ready hold and fade, with the connected API. */
  onReady: (api: Api, needsSetup: boolean) => void;
  /** Design preview only: stay on a screen instead of moving on or fading out. */
  hold?: boolean;
  dockerInitial?: Partial<DockerLocal>;
  /** The stored answer to "Found your JARVIS data" (the marker's `data`), if any. */
  initialData?: DataChoice | null;
  /** Design preview only: what the shell found, for a preview that opens on the `found` screen. */
  initialExisting?: ExistingData;
}

export function FirstRun({ deps, bootDeps, initialStep, resumed, onReady, hold, dockerInitial, initialData = null, initialExisting }: FirstRunProps) {
  const [step, setStep] = useState<FlowStep>(initialStep);
  const [failed, setFailed] = useState(false);
  const [data, setData] = useState<DataChoice | null>(initialData);
  const [existing, setExisting] = useState<ExistingData | null>(initialExisting ?? null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const [announce, setAnnounce] = useState('');
  const [leaving, setLeaving] = useState(false);
  const [handoff, setHandoff] = useState<{ api: Api; needsSetup: boolean } | null>(null);

  // Each step is written to the shell's marker as it is entered, so a closed window resumes where it stopped.
  useEffect(() => {
    const p = persistFor(step);
    if (!p || hold) return;
    void (p.kind === 'step' ? deps.setStep(p.step as 'check' | 'docker' | 'database') : deps.complete()).catch(() => {});
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  // Ready: hold 250 ms, fade 200 ms, then hand over.
  useEffect(() => {
    if (step !== 'ready' || !handoff || hold) return;
    const t1 = setTimeout(() => setLeaving(true), READY_HOLD_MS);
    const t2 = setTimeout(() => onReady(handoff.api, handoff.needsSetup), READY_HOLD_MS + READY_FADE_MS);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [step, handoff, hold]); // eslint-disable-line react-hooks/exhaustive-deps

  const go = (e: Parameters<typeof advance>[1], ctx?: Parameters<typeof advance>[2]) => { setFailed(false); setStep((s) => advance(s, e, ctx)); };
  // After the check: ask about existing data once (a developer set-up, no stored answer). Anything the shell cannot answer means "none".
  const checkPassed = () => {
    void (async () => {
      let found: ExistingData | null = null;
      let stored: DataChoice | null = data;
      try { found = await deps.existingData(); } catch { /* no existing data */ }
      if (found?.kind === 'sourceSetup' && !stored) { try { stored = (await deps.status()).data ?? null; } catch { /* treat as unanswered */ } }
      if (!alive.current) return;
      if (stored) setData(stored);
      setExisting(found);
      go('checkPassed', { askData: shouldAskData(found, stored) });
    })();
  };
  const chooseFresh = async () => { await deps.chooseData('fresh'); if (alive.current) setData('fresh'); };
  return (
    <Shell step={step} failed={failed} announce={announce} leaving={leaving}>
      {step === 'welcome' && <WelcomeStep guard={!hold} onStart={() => go('start')} />}
      {step === 'check' && <CheckStep deps={deps} hold={hold} onPassed={checkPassed} onFailedChange={setFailed} />}
      {step === 'found' && <FoundStep deps={deps} existing={existing ?? { sourcePath: null }} onChosen={(c) => { setData(c); go('dataChosen'); }} />}
      {step === 'docker' && <DockerStep deps={deps} onDone={() => go('dockerDone')} onFailedChange={setFailed} announce={setAnnounce} {...(dockerInitial ? { initial: dockerInitial } : {})} />}
      {(step === 'database' || step === 'ready') && (
        <DatabaseStep key="db" bootDeps={bootDeps} resumed={resumed} onReady={(api, needsSetup) => { setHandoff({ api, needsSetup }); go('bootReady'); }} onFailedChange={setFailed} copyText={deps.copyText} announce={setAnnounce} data={data} onStartFresh={chooseFresh} />
      )}
    </Shell>
  );
}
