import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeStatus, type PocketStatus, type PocketTask, type TtsProfile } from '../src/pocket-status.ts';
import { BLOCKER_FALLBACK, CREDIT, UV_COMMAND, UV_MESSAGE, VOICES, freshUi, pocketView, recommendedModel, type PocketInput, type PocketUi, type Body } from '../src/pocket-setup.ts';

/** Sizes carry a no-break space so a number never parts from its unit; the tests read them as plain spaces. */
const plain = (t: string | null | undefined) => (t ?? '').replace(/ /g, ' ');
const mk = (t: Partial<PocketTask> & { kind: string }): PocketTask => ({ phase: '', status: t.error ? 'error' : 'running', cancellable: true, freedBytes: null, doneBytes: 0, totalBytes: 0, percent: null, estimated: false, etaS: null, elapsedS: 0, ...t });
const base = (over: Partial<PocketStatus> = {}): PocketStatus => ({
  state: 'not_installed', installed: false, canInstall: true, downloadedModel: null, model: null, voice: null, models: [], voices: [], memory: { availableMb: 8000, totalMb: 16000 }, task: null, diskUsedMb: 0, partialBytes: 0, ...over,
});
const piperTts: TtsProfile = { engine: 'piper', active: 'piper', model: 'english', voice: 'eve' };
const input = (status: PocketStatus | null, ui: Partial<PocketUi> = {}, tts: TtsProfile = piperTts, sample: PocketInput['sample'] = { voice: null, status: 'idle' }): PocketInput => ({ status, tts, sample, ui: { ...freshUi(), selected: 'pocket', ...ui } });
const primaries = (v: ReturnType<typeof pocketView>) => (v.flow?.primary ? 1 : 0) + (v.notice?.actions.filter((a) => a.primary).length ?? 0);
const kind = (v: ReturnType<typeof pocketView>): Body['kind'] | undefined => v.flow?.body.kind;
const taskOf = (v: ReturnType<typeof pocketView>) => (v.flow?.body.kind === 'task' ? v.flow.body.box : null);
const step = (v: ReturnType<typeof pocketView>) => v.flow?.steps.find((s) => s.status === 'now')?.id;

test('Piper is the card that is checked by default and the flow stays closed', () => {
  const v = pocketView(input(base(), { selected: null }));
  assert.equal(v.flow, null);
  assert.deepEqual(v.cards.map((c) => [c.id, c.checked]), [['piper', true], ['pocket', false]]);
  assert.equal(v.summary, 'Piper, built in');
  assert.equal(v.cards[1]!.chip.text, 'Not set up');
});

test('not installed, can install: one primary, Install add-on', () => {
  const v = pocketView(input(base()));
  assert.equal(step(v), 1);
  assert.equal(v.flow?.primary?.label, 'Install add-on');
  assert.equal(primaries(v), 1);
});

test('not installed, cannot install: the blocker, no Install button, the command to copy in a box', () => {
  const v = pocketView(input(base({ canInstall: false, installBlocker: 'Run the script.' })));
  assert.equal(v.flow?.primary, null);
  assert.deepEqual(v.flow?.body, { kind: 'install', text: 'Run the script.', canInstall: false, command: 'scripts/setup.ps1 -Voice -Pocket' });
  const dflt = pocketView(input(base({ canInstall: false }))).flow!.body as { text: string };
  assert.equal(dflt.text, BLOCKER_FALLBACK);
});

test('installing: an estimated progress box with Cancel, no primary', () => {
  const v = pocketView(input(base({ state: 'installing', task: mk({ kind: 'install', phase: 'downloading', doneBytes: 0, totalBytes: 0, percent: 41, estimated: true, etaS: null, elapsedS: 20 }) })));
  const b = taskOf(v)!;
  assert.equal(b.status, 'running');
  assert.deepEqual(b.value, { kind: 'estimate', percent: 41 });
  assert.equal(b.canCancel, true);
  assert.equal(b.detail, 'Downloading packages');
  assert.equal(primaries(v), 0);
  assert.equal(v.cards[1]!.chip.text, 'Setting up');
});

test('installing with no figure: an elapsed counter, not a made-up percent', () => {
  const v = pocketView(input(base({ state: 'installing', task: mk({ kind: 'install', phase: '', doneBytes: 0, totalBytes: 0, percent: null, estimated: true, etaS: null, elapsedS: 12 }) })));
  assert.deepEqual(taskOf(v)!.value, { kind: 'unknown', elapsedS: 12 });
});

test('install error: the error sentence; Try again is offered', () => {
  const v = pocketView(input(base({ task: mk({ kind: 'install', phase: '', percent: 30, estimated: true, elapsedS: 9, error: 'Disk is full.' }) })));
  const b = taskOf(v)!;
  assert.equal(b.status, 'error');
  assert.equal(b.error, 'Disk is full.');
  assert.equal(b.retry?.label, 'Try again');
  assert.equal(b.retryPrimary, true);
  assert.equal(b.command, undefined);
  assert.equal(v.flow?.primary, null);
});

test('install error because uv is missing: plain words, the command to copy is the main action, Try again is not', () => {
  const v = pocketView(input(base({ task: mk({ kind: 'install', percent: 30, estimated: true, error: "The add-on could not be installed because 'uv' was not found." }) })));
  const b = taskOf(v)!;
  assert.equal(b.error, UV_MESSAGE);
  assert.match(b.error!, /One more free tool is needed first/);
  assert.equal(b.label, "Couldn't install the add-on");
  assert.equal(b.retryPrimary, false);
  assert.deepEqual(b.command, { text: UV_COMMAND, label: 'Copy command' });
});

test('installed, no model: options with the recommended one picked, Download is the primary', () => {
  const v = pocketView(input(base({ state: 'installed_no_model', installed: true })));
  assert.equal(step(v), 2);
  const b = v.flow!.body as Extract<Body, { kind: 'models' }>;
  assert.equal(b.options.length, 3);
  assert.deepEqual(b.options.filter((o) => o.recommended).map((o) => o.name), ['Standard']);
  assert.equal(b.options.find((o) => o.checked)?.name, 'Standard');
  assert.equal(b.warning, null);
  assert.equal(v.flow?.primary?.label, 'Download (Standard, 219 MB)');
  assert.equal(v.flow?.steps[0]!.summary, null);
});

test('low memory: one recommended model (Small) is the badge, the pre-selection, the button label and the warning', () => {
  const low = base({ state: 'installed_no_model', installed: true, memory: { availableMb: 2300, totalMb: 8000 } });
  const v = pocketView(input(low));
  const b = v.flow!.body as Extract<Body, { kind: 'models' }>;
  assert.deepEqual(b.options.filter((o) => o.recommended).map((o) => o.name), ['Small']);
  assert.equal(b.options.find((o) => o.checked)?.name, 'Small');
  assert.equal(v.flow?.primary?.label, 'Download (Small, 47 MB)');
  // Nothing fits, so the smallest is recommended and the warning is about that model, with no lighter one to point to.
  assert.match(plain(b.warning), /Small is the lightest voice \(about 0\.5 GB/);
  assert.doesNotMatch(plain(b.warning), /Standard|needs only/);
  // The owner can still pick a bigger one: then the warning is about it and names a lighter one.
  const v2 = pocketView(input(low, { pickedModel: 'english' }));
  const w = plain((v2.flow!.body as Extract<Body, { kind: 'models' }>).warning!);
  assert.match(w, /about 2\.3 GB of free memory/);
  assert.match(w, /needs about 1\.1 GB/);
  assert.match(w, /Medium needs only 0\.6 GB/);
  assert.equal(v2.flow?.primary?.label, 'Download (Standard, 219 MB)');
});

test('the size claim is worked out from what is already installed and the chosen model', () => {
  const blurb = (v: ReturnType<typeof pocketView>) => plain(v.cards[1]!.blurb);
  assert.match(blurb(pocketView(input(base()))), /Needs about 920 MB: the add-on \(about 700 MB\) and the Standard voice model \(219 MB\)/);
  const small = pocketView(input(base({ memory: { availableMb: 2300, totalMb: 8000 } })));
  assert.match(blurb(small), /Needs about 750 MB: the add-on \(about 700 MB\) and the Small voice model \(47 MB\)/);
  assert.doesNotMatch(blurb(small), /1\.3 GB/);
  assert.match(blurb(pocketView(input(base({ state: 'installed_no_model', installed: true })))), /Needs the Standard voice model: 219 MB\./);
  assert.match(blurb(pocketView(input(base({ state: 'ready', installed: true, downloadedModel: 'english', diskUsedMb: 1300 })))), /Installed, using about 1\.3 GB\./);
});

test('recommendation: the largest model that fits plus 2 GB of room, else the smallest', () => {
  const m = [{ id: 'english', ramMb: 1100 }, { id: 'english_7m_2026-10', ramMb: 600 }, { id: 'english_2m_2026-10', ramMb: 500 }];
  assert.equal(recommendedModel(m, 900), 'english_2m_2026-10');
  assert.equal(recommendedModel(m, 1800), 'english_2m_2026-10');
  assert.equal(recommendedModel(m, 2700), 'english_7m_2026-10');
  assert.equal(recommendedModel(m, 3200), 'english');
  assert.equal(recommendedModel(m, 8000), 'english');
  assert.equal(recommendedModel(m, null), 'english');
});

test('downloading: a real percent with MB and time left, no primary, Cancel allowed', () => {
  const v = pocketView(input(base({ state: 'downloading', installed: true, task: mk({ kind: 'download', phase: 'downloading', doneBytes: 92_000_000, totalBytes: 219_000_000, percent: 42, estimated: false, etaS: 41, elapsedS: 30 }) })));
  const b = taskOf(v)!;
  assert.deepEqual(b.value, { kind: 'percent', percent: 42 });
  assert.equal(b.detail, '92 of 219 MB');
  assert.equal(b.etaS, 41);
  assert.equal(b.label, 'Downloading the voice');
  assert.equal(b.canCancel, true);
  assert.equal(primaries(v), 0);
});

test('a download that failed offline offers Resume with what is already on disk', () => {
  const v = pocketView(input(base({ state: 'installed_no_model', installed: true, task: mk({ kind: 'download', phase: 'downloading', doneBytes: 92_000_000, totalBytes: 219_000_000, percent: 42, estimated: false, etaS: null, elapsedS: 30, error: "Can't reach the download site." }) })));
  const b = taskOf(v)!;
  assert.equal(b.status, 'error');
  assert.equal(b.retry?.label, 'Resume (92 of 219 MB done)');
  assert.equal(b.canCancel, false);
});

test('a stopped download (remembered here or kept on disk) shows Cancelled with Resume', () => {
  const s = base({ state: 'installed_no_model', installed: true });
  const here = pocketView(input(s, { cancelled: { kind: 'download', doneBytes: 92_000_000, totalBytes: 219_000_000 } }));
  assert.equal(taskOf(here)!.status, 'cancelled');
  assert.equal(taskOf(here)!.retry?.label, 'Resume (92 of 219 MB done)');
  const disk = pocketView(input({ ...s, partialBytes: 50_000_000 }));
  assert.equal(taskOf(disk)!.status, 'cancelled');
  assert.match(taskOf(disk)!.retry!.label, /^Resume \(50 of 219 MB done\)$/);
  const inst = pocketView(input(base(), { cancelled: { kind: 'install', doneBytes: 0, totalBytes: 0 } }));
  assert.equal(taskOf(inst)!.retry?.label, 'Try again');
});

test('checking the voice after the download is an unknown or estimated box without Cancel', () => {
  const v = pocketView(input(base({ state: 'downloading', installed: true, task: mk({ kind: 'download', phase: 'verifying', cancellable: false, doneBytes: 0, totalBytes: 0, percent: null, estimated: true, etaS: null, elapsedS: 2 }) })));
  assert.equal(taskOf(v)!.label, 'Checking the voice…');
  assert.equal(taskOf(v)!.canCancel, false);
});

test('ready with no voice picked: no primary until one is picked, then Use Pocket voice', () => {
  const s = base({ state: 'ready', installed: true, downloadedModel: 'english', model: 'english' });
  const none = pocketView(input(s, {}, { ...piperTts, voice: '' }));
  assert.equal(step(none), 3);
  assert.equal(none.flow?.primary, null);
  assert.equal((none.flow!.body as Extract<Body, { kind: 'voices' }>).voices.filter((c) => c.selected).length, 0);
  const picked = pocketView(input(s, { pickedVoice: 'anna' }, { ...piperTts, voice: '' }));
  assert.equal(picked.flow?.primary?.label, 'Use Pocket voice');
  assert.equal((picked.flow!.body as Extract<Body, { kind: 'voices' }>).voices.find((c) => c.selected)?.id, 'anna');
  assert.equal(plain(picked.flow?.steps[1]!.summary), 'Standard model, 219 MB');
  assert.deepEqual(picked.flow?.secondary.map((a) => a.id), ['change-model']);
});

test('ready with the saved voice: Use Pocket voice is the one primary action', () => {
  const v = pocketView(input(base({ state: 'ready', installed: true, downloadedModel: 'english', model: 'english', voice: 'eve' })));
  assert.equal(v.flow?.primary?.label, 'Use Pocket voice');
  assert.equal(primaries(v), 1);
  assert.equal(v.cards[1]!.chip.text, 'Ready');
});

test('change model reopens step 2 with a way back', () => {
  const v = pocketView(input(base({ state: 'ready', installed: true, downloadedModel: 'english', model: 'english' }), { changeModel: true, pickedModel: 'english_7m_2026-10' }));
  assert.equal(step(v), 2);
  assert.equal(v.flow?.primary?.label, 'Download (Medium, 66 MB)');
  assert.deepEqual(v.flow?.secondary.map((a) => a.id), ['keep-model']);
});

test('a sample that is preparing or playing marks that one chip, and nothing else moves', () => {
  const s = base({ state: 'ready', installed: true, downloadedModel: 'english', model: 'english', voice: 'eve' });
  const prep = pocketView(input(s, {}, piperTts, { voice: 'anna', status: 'preparing' }));
  const b = prep.flow!.body as Extract<Body, { kind: 'voices' }>;
  assert.equal(b.voices.find((c) => c.id === 'anna')!.preparing, true);
  assert.deepEqual(Object.keys(b).sort(), ['hint', 'kind', 'sampleError', 'voices', 'warning']);
  const play = pocketView(input(s, {}, piperTts, { voice: 'george', status: 'playing' }));
  assert.deepEqual((play.flow!.body as Extract<Body, { kind: 'voices' }>).voices.filter((c) => c.playing).map((c) => c.id), ['george']);
  const err = pocketView(input(s, {}, piperTts, { voice: 'george', status: 'error', message: 'JARVIS is busy right now.' }));
  assert.equal((err.flow!.body as Extract<Body, { kind: 'voices' }>).sampleError, 'JARVIS is busy right now.');
});

test('the voice hint says what to do, and when no voice is chosen says Pick a voice', () => {
  const s = base({ state: 'ready', installed: true, downloadedModel: 'english', model: 'english', voice: '' });
  const none = pocketView(input(s, {}, { ...piperTts, voice: '' })).flow!.body as Extract<Body, { kind: 'voices' }>;
  assert.match(none.hint, /^Pick a voice to use Pocket\./);
  const some = pocketView(input(s, { pickedVoice: 'anna' }, { ...piperTts, voice: '' })).flow!.body as Extract<Body, { kind: 'voices' }>;
  assert.match(some.hint, /^Tap a name to pick it, ▷ to hear it\./);
});

test('pending switch: every step done, Switching to Pocket said once, no primary', () => {
  const v = pocketView(input(base({ state: 'ready', installed: true, downloadedModel: 'english', model: 'english', voice: 'eve' }), {}, { engine: 'pocket', active: 'piper', pending: 'pocket', model: 'english', voice: 'eve' }));
  assert.equal(v.summary, 'Switching to Pocket');
  assert.equal(v.cards[1]!.chip.text, 'Next reply');
  assert.deepEqual(v.flow?.steps.map((s) => s.status), ['done', 'done', 'done']);
  assert.equal(v.flow?.steps[2]!.summary, 'Pocket, Eve');
  assert.equal(primaries(v), 0);
  assert.deepEqual(v.flow?.secondary.map((a) => a.id), ['change-voice', 'change-model', 'use-piper']);
});

test('active: the stepper is finished (step 3 Done, Pocket, Eve), the voices fold away, Use Piper again is secondary', () => {
  const v = pocketView(input(base({ state: 'active', installed: true, downloadedModel: 'english', model: 'english', voice: 'eve' }), {}, { engine: 'pocket', active: 'pocket', model: 'english', voice: 'eve' }));
  assert.equal(v.flow?.body, null);
  assert.equal(step(v), undefined);
  assert.deepEqual(v.flow?.steps.map((s) => s.status), ['done', 'done', 'done']);
  assert.equal(v.flow?.steps[2]!.summary, 'Pocket, Eve');
  assert.deepEqual(v.flow?.secondary.map((a) => a.id), ['change-voice', 'change-model', 'use-piper']);
  assert.equal(primaries(v), 0);
  assert.equal(v.summary, 'Pocket, Eve');
  assert.equal(v.cards[1]!.chip.text, 'In use');
  assert.equal(v.cards[0]!.chip.text, 'Default');
  assert.equal(v.cards[1]!.checked, true);
  // the one accent is on the engine in use
  assert.deepEqual(v.cards.map((c) => [c.id, c.inUse]), [['piper', false], ['pocket', true]]);
  // Change voice unfolds the chips with a way back
  const open = pocketView(input(base({ state: 'active', installed: true, downloadedModel: 'english', model: 'english', voice: 'eve' }), { changeVoice: true }, { engine: 'pocket', active: 'pocket', model: 'english', voice: 'eve' }));
  assert.equal(step(open), 3);
  assert.equal(open.flow?.body?.kind, 'voices');
  assert.deepEqual(open.flow?.secondary.map((a) => a.id), ['keep-voice']);
});

test('while Piper speaks the Piper card is the one in use, even with the Pocket card open', () => {
  const v = pocketView(input(base()));
  assert.deepEqual(v.cards.map((c) => [c.id, c.checked, c.inUse]), [['piper', false, true], ['pocket', true, false]]);
});

test('the step after the current one says Next, the one after that Later', () => {
  const v = pocketView(input(base()));
  assert.deepEqual(v.flow?.steps.map((s) => s.stateWord), ['', 'Next', 'Later']);
});

test('fallback: one notice with Try Pocket again as the only primary and Keep Piper, details kept, shown until dismissed', () => {
  const tts: TtsProfile = { engine: 'pocket', active: 'piper', model: 'english', voice: 'eve', fallback: { reason: 'The voice engine stopped (out of memory).' } };
  const s = base({ state: 'ready', installed: true, downloadedModel: 'english', model: 'english', voice: 'eve' });
  const v = pocketView(input(s, {}, tts));
  assert.equal(v.notice?.tone, 'warn');
  assert.equal(v.notice?.details, 'The voice engine stopped (out of memory).');
  assert.deepEqual(v.notice?.actions.map((a) => [a.action.id, a.action.label, a.primary]), [['try-pocket', 'Try Pocket again', true], ['keep-piper', 'Keep Piper', false]]);
  assert.equal(primaries(v), 1);
  const gone = pocketView(input(s, { fallbackDismissed: true }, tts));
  assert.equal(gone.notice, null);
});

test('remove: offered once something is installed, hidden while a task runs, and nothing else is primary while confirming', () => {
  assert.equal(pocketView(input(base())).footer.canRemove, false);
  const ready = pocketView(input(base({ state: 'ready', installed: true, downloadedModel: 'english', model: 'english', diskUsedMb: 1300 })));
  assert.equal(ready.footer.canRemove, true);
  assert.equal(ready.footer.freedText, 'Frees about 1.3 GB');
  const busy = pocketView(input(base({ state: 'downloading', installed: true, task: mk({ kind: 'download', phase: '', doneBytes: 1, totalBytes: 2, percent: 5, elapsedS: 1 }) }), { confirmRemove: true }));
  assert.equal(busy.footer.canRemove, false);
  assert.equal(busy.footer.confirmRemove, false);
  const confirming = pocketView(input(base({ state: 'ready', installed: true, downloadedModel: 'english', model: 'english', voice: 'eve' }), { confirmRemove: true }));
  assert.equal(confirming.footer.confirmRemove, true);
  assert.equal(confirming.flow?.primary, null);
});

test('after remove the result says what was freed and offers Set up Pocket, so there is no dead end', () => {
  const v = pocketView(input(base(), { freedMb: 1300, selected: null }));
  assert.equal(v.notice?.text, 'Pocket removed. Freed 1.3 GB.');
  assert.deepEqual(v.notice?.actions.map((a) => [a.action.id, a.primary]), [['setup-pocket', true]]);
  const open = pocketView(input(base(), { freedMb: 1300 }));
  assert.deepEqual(open.notice?.actions, []);
});

test('the credit line and the voice allow-list are fixed', () => {
  assert.match(CREDIT, /Kyutai.*CC BY 4\.0/);
  assert.equal(VOICES.length, 12);
  for (const banned of ['alba', 'cosette', 'jean', 'giovanni', 'lola', 'juergen', 'rafael']) assert.ok(!(VOICES as readonly string[]).includes(banned), banned);
  assert.equal(pocketView(input(base({ state: 'ready', installed: true, downloadedModel: 'english', model: 'english', voices: [{ id: 'alba' }, { id: 'eve' }, { id: 'cosette' }] }))).flow !== null, true);
});

test('only licensed voices are shown even when the sidecar lists others', () => {
  const v = pocketView(input(base({ state: 'ready', installed: true, downloadedModel: 'english', model: 'english', voices: [{ id: 'alba' }, { id: 'eve' }, { id: 'cosette' }, { id: 'anna' }] })));
  assert.deepEqual((v.flow!.body as Extract<Body, { kind: 'voices' }>).voices.map((c) => c.id), ['anna', 'eve']);
});

test('without a status yet (loading) the section still shows a calm step 1', () => {
  const v = pocketView(input(null));
  assert.equal(step(v), 1);
  assert.equal(kind(v), 'install');
});

test('normalizeStatus reads camelCase and snake_case, and rejects junk', () => {
  assert.equal(normalizeStatus(null), null);
  assert.equal(normalizeStatus({ state: 'nonsense' }), null);
  const s = normalizeStatus({ state: 'installed_no_model', can_install: true, models: [{ id: 'english', ram_mb: 1100, fits_memory: false }], voices: ['eve', { id: 'anna' }], memory: { available_mb: 2300, total_mb: 8000 }, task: { kind: 'download', phase: 'downloading', done_bytes: 5, total_bytes: 10, percent: 50, estimated: false, eta_s: 4, elapsed_s: 2 }, disk_used_mb: 12, partial_bytes: 3 })!;
  assert.equal(s.installed, true);
  assert.equal(s.models[0]!.fitsMemory, false);
  assert.deepEqual(s.voices.map((v) => v.id), ['eve', 'anna']);
  assert.equal(s.memory?.availableMb, 2300);
  assert.equal(s.task?.doneBytes, 5);
  assert.equal(s.task?.etaS, 4);
  assert.equal(s.partialBytes, 3);
  assert.equal(normalizeStatus({ state: 'not_installed', canInstall: false, installBlocker: 'x' })!.canInstall, false);
  assert.equal(normalizeStatus({ state: 'not_installed' })!.installed, false);
});

test('the sidecar status exactly as the contract describes it reads into the view model', () => {
  const wire = {
    state: 'downloading', installed: true, canInstall: true, installBlocker: null, engine: 'piper', model: 'english', voice: 'eve', downloadedModel: null, partialBytes: 0,
    models: [{ id: 'english', label: 'Standard (most natural)', diskMb: 219, ramMb: 1100, speed: 'x', recommended: true, fitsMemory: true }],
    voices: [{ id: 'eve', label: 'Eve', licence: 'CC BY 4.0' }], memory: { availableMb: 6000, totalMb: 16000 },
    task: { kind: 'download', phase: 'verifying', status: 'running', doneBytes: 219_000_000, totalBytes: 219_000_000, percent: null, estimated: true, etaS: null, elapsedS: 3, cancellable: false, error: null, errorKind: null, freedBytes: null },
    diskUsedMb: 230, credit: 'c',
  };
  const s = normalizeStatus(wire)!;
  assert.equal(s.task?.status, 'running');
  assert.equal(s.task?.cancellable, false);
  assert.equal(s.task?.error, undefined);
  assert.equal(s.installBlocker, undefined);
  assert.equal(s.downloadedModel, null);
  const box = taskOf(pocketView(input(s)))!;
  assert.equal(box.label, 'Checking the voice…');
  assert.equal(box.canCancel, false);
  assert.deepEqual(box.value, { kind: 'unknown', elapsedS: 3 });
});

test('a finished task stays in the status until the next action: done tasks are not shown, a finished remove says what it freed', () => {
  const done = pocketView(input(base({ state: 'installed_no_model', installed: true, task: mk({ kind: 'install', status: 'done', percent: 100 }) })));
  assert.equal(kind(done), 'models');
  const removed = pocketView(input(base({ task: mk({ kind: 'remove', status: 'done', freedBytes: 1_234_000_000 }) }), { selected: null }));
  assert.equal(removed.notice?.text, 'Pocket removed. Freed 1.2 GB.');
  const removing = pocketView(input(base({ state: 'ready', installed: true, task: mk({ kind: 'remove', phase: 'removing' }) })));
  assert.equal(taskOf(removing)!.label, 'Removing Pocket');
  assert.equal(taskOf(removing)!.canCancel, false);
});

test('the Pocket card says Needs attention after a fallback, never Ready beside "switched to Piper"', () => {
  const tts: TtsProfile = { engine: 'pocket', active: 'piper', model: 'english', voice: 'eve', fallback: { reason: 'x' } };
  const v = pocketView(input(base({ state: 'ready', installed: true, downloadedModel: 'english', model: 'english', voice: 'eve' }), {}, tts));
  assert.deepEqual(v.cards[1]!.chip, { text: 'Needs attention', tone: 'warn' });
  assert.equal(v.cards[1]!.inUse, false);
});

test('a failed task is titled for what failed, not as if it were still running', () => {
  const inst = taskOf(pocketView(input(base({ task: mk({ kind: 'install', percent: 30, estimated: true, error: 'Disk is full.' }) }))))!;
  assert.equal(inst.label, "Couldn't install the add-on");
  const dl = taskOf(pocketView(input(base({ state: 'installed_no_model', installed: true, task: mk({ kind: 'download', phase: 'downloading', doneBytes: 5, totalBytes: 10, percent: 50, error: 'Offline.' }) }))))!;
  assert.equal(dl.label, "Couldn't download the voice");
  const run = taskOf(pocketView(input(base({ state: 'installing', task: mk({ kind: 'install', percent: 40, estimated: true }) }))))!;
  assert.equal(run.label, 'Installing the add-on');
});

test('sizes carry a no-break space and a finished step does not repeat the word Done', () => {
  const v = pocketView(input(base({ state: 'installed_no_model', installed: true })));
  const b = v.flow!.body as Extract<Body, { kind: 'models' }>;
  assert.ok(b.options.every((o) => /\d MB/.test(o.diskText) && /\d GB/.test(o.ramText)));
  assert.match(v.cards[1]!.blurb, /\d MB/);
  assert.equal(v.flow?.steps[0]!.summary, null);
});

test('with Piper speaking and nothing to change there is no Piper sentence to repeat the badge', () => {
  const v = pocketView(input(base(), { selected: null }));
  assert.equal(v.piper.text, '');
  assert.equal(v.piper.action, null);
});
