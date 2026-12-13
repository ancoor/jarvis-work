/**
 * What the sidecar tells the Speaking voice section (the second voice engine, Pocket). The status comes from GET /voice/pocket/status (the wire
 * shape is PocketStatus in @jarvis/voice); `normalizeStatus` reads it into the smaller shape the view model uses, tolerating missing fields.
 * The choice of engine rides the existing voice profile message (profile.tts) and the set_tts / tts_sample commands.
 */
import type { TtsEngine, VoiceSampleMessage, VoiceTtsState } from '@jarvis/voice';

export type PocketState = 'not_installed' | 'installing' | 'installed_no_model' | 'downloading' | 'ready' | 'active';
export type EngineId = TtsEngine;

export interface PocketModelInfo { id: string; name?: string | undefined; diskMb?: number | undefined; ramMb?: number | undefined; recommended?: boolean | undefined; fitsMemory?: boolean | undefined }
export interface PocketVoiceInfo { id: string; name?: string | undefined }
export interface PocketTask {
  kind: string;
  phase: string;
  status: 'running' | 'done' | 'error' | 'cancelled';
  /** Whether the Cancel button should be offered (a final check cannot be stopped). */
  cancellable: boolean;
  /** Remove only: bytes freed. */
  freedBytes: number | null;
  doneBytes: number;
  totalBytes: number;
  percent: number | null;
  estimated: boolean;
  etaS: number | null;
  elapsedS: number;
  error?: string | undefined;
}
export interface PocketStatus {
  state: PocketState;
  installed: boolean;
  canInstall: boolean;
  installBlocker?: string | undefined;
  /** The model that is on disk and verified, or null. */
  downloadedModel: string | null;
  /** The model and voice the owner chose (defaults when nothing was chosen). */
  model: string | null;
  voice: string | null;
  models: PocketModelInfo[];
  voices: PocketVoiceInfo[];
  memory: { availableMb: number; totalMb: number } | null;
  task: PocketTask | null;
  diskUsedMb: number;
  /** Bytes already on disk from a stopped download (so the button can say Resume). */
  partialBytes: number;
  credit?: string | undefined;
}

/** profile.tts, as the sidecar sends it. */
export type TtsProfile = VoiceTtsState;

/** {tts_sample: ...} from the sidecar. */
export type TtsSampleMessage = VoiceSampleMessage['tts_sample'];

/** The two shell to sidecar commands. */
export type TtsCommand =
  | { type: 'set_tts'; engine: EngineId; model?: string; voice?: string }
  | { type: 'tts_sample'; action: 'play' | 'stop'; model: string; voice: string };

const STATES: readonly string[] = ['not_installed', 'installing', 'installed_no_model', 'downloading', 'ready', 'active'];

const rec = (x: unknown): Record<string, unknown> | null => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : null);
const pick = (o: Record<string, unknown>, ...keys: string[]): unknown => { for (const k of keys) if (o[k] !== undefined && o[k] !== null) return o[k]; return undefined; };
const num = (x: unknown, d = 0) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
const str = (x: unknown): string | undefined => (typeof x === 'string' && x ? x : undefined);

function normalizeTask(x: unknown): PocketTask | null {
  const t = rec(x);
  if (!t) return null;
  const percent = pick(t, 'percent');
  const st = str(pick(t, 'status'));
  const kind = str(pick(t, 'kind')) ?? 'install';
  const phase = str(pick(t, 'phase')) ?? '';
  const eta = pick(t, 'etaS', 'eta_s');
  const freed = pick(t, 'freedBytes', 'freed_bytes');
  return {
    kind,
    phase,
    status: st === 'done' || st === 'error' || st === 'cancelled' ? st : 'running',
    cancellable: pick(t, 'cancellable') === undefined ? phase !== 'verifying' : pick(t, 'cancellable') === true,
    freedBytes: typeof freed === 'number' ? freed : null,
    doneBytes: num(pick(t, 'doneBytes', 'done_bytes')),
    totalBytes: num(pick(t, 'totalBytes', 'total_bytes')),
    percent: typeof percent === 'number' && Number.isFinite(percent) ? percent : null,
    estimated: pick(t, 'estimated') === true,
    etaS: typeof eta === 'number' ? eta : null,
    elapsedS: num(pick(t, 'elapsedS', 'elapsed_s')),
    error: str(pick(t, 'error')),
  };
}

/** Turn the status JSON into the shape the view model uses, or null when it is not a status at all. */
export function normalizeStatus(raw: unknown): PocketStatus | null {
  const o = rec(raw);
  if (!o) return null;
  const state = str(pick(o, 'state'));
  if (!state || !STATES.includes(state)) return null;
  const models = (Array.isArray(o['models']) ? o['models'] : []).flatMap((m): PocketModelInfo[] => {
    const r = rec(m);
    const id = r && str(r['id']);
    if (!r || !id) return [];
    return [{ id, name: str(r['name'] ?? r['label']), diskMb: typeof pick(r, 'diskMb', 'size_mb', 'sizeMb') === 'number' ? (pick(r, 'diskMb', 'size_mb', 'sizeMb') as number) : undefined, ramMb: typeof pick(r, 'ramMb', 'ram_mb') === 'number' ? (pick(r, 'ramMb', 'ram_mb') as number) : undefined, recommended: typeof r['recommended'] === 'boolean' ? r['recommended'] : undefined, fitsMemory: typeof pick(r, 'fitsMemory', 'fits_memory') === 'boolean' ? (pick(r, 'fitsMemory', 'fits_memory') as boolean) : undefined }];
  });
  const voices = (Array.isArray(o['voices']) ? o['voices'] : []).flatMap((v): PocketVoiceInfo[] => {
    if (typeof v === 'string') return [{ id: v }];
    const r = rec(v);
    const id = r && str(r['id']);
    return r && id ? [{ id, name: str(r['name']) }] : [];
  });
  const mem = rec(o['memory']);
  const availableMb = mem ? pick(mem, 'availableMb', 'available_mb') : undefined;
  const totalMb = mem ? pick(mem, 'totalMb', 'total_mb') : undefined;
  return {
    state: state as PocketState,
    installed: pick(o, 'installed') === true || (state !== 'not_installed' && state !== 'installing'),
    canInstall: pick(o, 'canInstall', 'can_install') !== false,
    installBlocker: str(pick(o, 'installBlocker', 'install_blocker')),
    downloadedModel: str(pick(o, 'downloadedModel', 'downloaded_model')) ?? null,
    model: str(o['model']) ?? null,
    voice: str(o['voice']) ?? null,
    models,
    voices,
    memory: typeof availableMb === 'number' ? { availableMb, totalMb: num(totalMb) } : null,
    task: normalizeTask(o['task']),
    diskUsedMb: num(pick(o, 'diskUsedMb', 'disk_used_mb')),
    partialBytes: num(pick(o, 'partialBytes', 'partial_bytes')),
    credit: str(o['credit']),
  };
}

/** The shell's connection to the four long-job endpoints (the real one talks HTTP to the sidecar; the preview has a scripted one). */
export interface PocketClient {
  status(): Promise<PocketStatus | null>;
  install(): Promise<void>;
  download(model: string, voice: string): Promise<void>;
  cancel(): Promise<void>;
  remove(): Promise<{ freedMb?: number | undefined }>;
  /** Optional push (the preview uses it so a test can move a bar one step at a time); the real client is polled. */
  subscribe?(cb: () => void): () => void;
}
