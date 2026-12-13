/**
 * First-run flow checks: every screen and state of ?screen=firstrun&step=... is opened in a real browser at 390, 840x500 and 1280, and every
 * button is clicked like a person would. The preview's fake shell records each call it receives in window.__frCalls.
 *   FR_ONLY=1 node apps/desktop/scripts/ui-check.mjs      runs just this group.
 * The words come from src/firstrun/copy.ts (Node strips the types), so a wording change is followed, not re-typed.
 */
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export default async function firstRunChecks({ OUT, send, run, shot, sleep, open, check, reachable }) {
  const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'firstrun');
  const copy = await import(pathToFileURL(join(src, 'copy.ts')).href);
  const types = await import(pathToFileURL(join(src, 'types.ts')).href);
  const { DOCKER_FAIL, ACTION_LABEL, checkFail, bootFail, DOCKER, WELCOME, CHECK, DATABASE, FOUND } = copy;

  const go = (step, w = 1280, h = 800) => open(`screen=firstrun&step=${step}`, w, h);
  const q = (sel) => run(`document.querySelector(${JSON.stringify(sel)})?.textContent?.replace(/\\s+/g, ' ').trim() ?? null`);
  const count = (sel) => run(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
  const exists = (sel) => run(`!!document.querySelector(${JSON.stringify(sel)})`);
  const calls = () => run(`window.__frCalls`);
  const clickText = (text, scope = '.fr') => run(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(scope)} + ' button')].find((x) => x.textContent.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(text)}); if (!b) return false; b.click(); return true; })()`);
  const buttons = () => run(`[...document.querySelectorAll('.fr-card button, .fr-cta button')].map((b) => b.textContent.replace(/\\s+/g, ' ').trim())`);
  const reach = (sel) => run(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); return el ? (${reachable})(el) : 'missing ' + ${JSON.stringify(sel)}; })()`);
  const noSideways = () => run(`document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.fr-journey, .fr-card, .fr-hero, .fr-cta, .fr-foot')].every((e) => { const r = e.getBoundingClientRect(); return r.left >= -1 && r.right <= innerWidth + 1; })`);
  const noScroll = () => run(`(() => { const f = document.querySelector('.fr'); return f.scrollHeight <= f.clientHeight + 1; })()`);
  const focusedText = () => run(`document.activeElement?.textContent?.replace(/\\s+/g, ' ').trim() ?? ''`);
  const press = (key, code, vk) => send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk }).then(() => send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk }));
  const journeyNow = () => run(`document.querySelector('.fr-seg[aria-current=step] span')?.textContent ?? null`);
  const motion = (value) => send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
  const BANNED = /WSL|Hyper-V|container|compose|Postgres|sidecar|migration|backend/i;

  console.log('\n---- first-run flow ----');

  // ---- every screen: fits, one heading, one primary at most, focus on the primary, targets 44px ----
  const screens = [
    ['welcome', 1, 'welcome'],
    ['check', 0], ['check-running', 0],
    ['docker-detecting', 0], ['docker-consent', 1], ['docker-downloading', 0], ['docker-installing', 0], ['docker-restart', 1],
    ['docker-restart-later', 1], ['docker-waiting', 0], ['docker-selfinstall', 1],
    ['db', 0], ['db-slow', 0], ['db-resumed', 0], ['db-adopted', 0], ['ready', 0],
    ['found', 1], ['found-long-path', 1], ['found-failed', 1],
  ];
  const vps = [[390, 844], [840, 500], [1280, 800]];
  for (const [step, primaries] of screens) {
    for (const [w, h] of vps) {
      await go(step, w, h);
      const tag = `[firstrun ${step} ${w}]`;
      check(await noSideways(), `${tag} no sideways scroll`);
      check((await count('h1')) === 1, `${tag} exactly one h1`);
      check((await count('.fr-primary')) === primaries, `${tag} ${primaries} primary action${primaries === 1 ? '' : 's'}`);
      check((await count('.fr-primary:not(:disabled)')) <= 1 && (await count('.fr-quiet')) <= 1, `${tag} never two primaries or two quiet buttons`);
      if (primaries) {
        check(await run(`document.activeElement === document.querySelector('[data-primary]')`), `${tag} the primary action has focus on entry`);
        if (h > 560) check(await run(`[...document.querySelectorAll('.fr-btn')].every((b) => b.getBoundingClientRect().height >= 44)`), `${tag} buttons are at least 44px tall`);
      }
      if (w === 840 && ['welcome', 'docker-consent', 'docker-restart'].includes(step)) check(await noScroll(), `${tag} nothing scrolls at 840x500`);
      if (w === 1280) check((step === 'welcome' ? await reach('.fr-cta') : await reach('.fr-card')) === 'ok', `${tag} the card is fully visible`);
      if (w !== 840) await shot(`firstrun-${step}-${w}`);
    }
  }

  // ---- the journey line ----
  await go('docker-consent', 1280, 800);
  check((await journeyNow()) === 'Docker' && (await run(`document.querySelectorAll('.fr-seg').length === 5 && document.querySelector('.fr-journey').tagName === 'NAV' && document.querySelector('.fr-journey ol') !== null`)), '[firstrun journey] a nav with five items, Docker is current');
  check(await run(`getComputedStyle(document.querySelector('.fr-segnote')).display === 'none'`), '[firstrun journey] wide window shows the labels, not the step note');
  await go('docker-consent', 390, 844);
  check((await q('.fr-segnote')) === 'Step 3 of 5 \u00b7 Docker' && await run(`getComputedStyle(document.querySelector('.fr-segnote')).display !== 'none' && document.querySelector('.fr-seg span').getBoundingClientRect().width <= 2`), '[firstrun journey] at 390 the labels give way to "Step 3 of 5 \u00b7 Docker" (labels stay for screen readers)');
  await go('welcome', 1280, 800);
  check(!(await exists('.fr-journey')), '[firstrun welcome] the journey line is not shown on Welcome');

  // ---- Welcome: the disclosure, Escape, Set up JARVIS ----
  await go('welcome', 1280, 800);
  check((await buttons()).join('|') === `${WELCOME.primary}|${WELCOME.open}`, '[firstrun welcome] one primary and one quiet button');
  check(JSON.stringify(await run(`[...document.querySelectorAll('.fr-promise')].map((c) => c.textContent.trim())`)) === JSON.stringify(WELCOME.chips) && WELCOME.chips[1] === 'Resumes if interrupted', '[firstrun welcome] the chips say "Resumes if interrupted"');
  await clickText(WELCOME.open);
  await sleep(250);
  check((await count('.fr-panel li')) === 4 && (await q('.fr-panel p')) === WELCOME.foot && (await reach('.fr-panel')) === 'ok', '[firstrun welcome] "What gets set up" opens four lines and the footnote, fully visible');
  check((await run(`document.querySelector('.fr-disc button').getAttribute('aria-expanded')`)) === 'true' && (await q('.fr-disc button')) === WELCOME.hide, '[firstrun welcome] the quiet button becomes "Hide" and is marked expanded');
  await shot('firstrun-welcome-open-1280');
  await press('Escape', 'Escape', 27);
  await sleep(150);
  check(!(await exists('.fr-panel')) && (await q('.fr-disc button')) === WELCOME.open, '[firstrun welcome] Escape closes the disclosure');
  await clickText(WELCOME.primary);
  await sleep(500);
  check((await q('h1')) === CHECK.title && (await journeyNow()) === 'Check', '[firstrun welcome] Set up JARVIS moves to the system check');

  // ---- System check ----
  await go('check', 1280, 800);
  check(JSON.stringify(await run(`[...document.querySelectorAll('.fr-st .v')].map((v) => v.textContent)`)) === JSON.stringify(['Windows 11', '48.0 GB free', 'Can save files', 'Turned on', 'Free']), '[firstrun check] the rows show real values in plain words');
  check((await count('.fr-st.done')) === 5 && (await count('.fr-primary')) === 0 && !(await exists('[role=alert]')), '[firstrun check] all five rows ok, no button, no alert');
  check(JSON.stringify(await run(`[...document.querySelectorAll('.fr-st > span:first-of-type')].map((v) => v.textContent)`)) === JSON.stringify(['Windows', 'Free space', 'Data folder', 'Virtualization', 'Network port']), '[firstrun check] the rows are Windows, Free space, Data folder, Virtualization, Network port');
  await go('check-running', 1280, 800);
  check((await count('.fr-st.cur')) === 1 && (await q('.fr-st.cur .v')) === CHECK.running && (await count('.fr-st.done')) === 0, '[firstrun check] a running check shows one row "Checking"');
  await shot('firstrun-check-running-1280');
  // each check failure: explained, one primary, focus on it
  for (const kind of types.CHECK_FAIL_KINDS) {
    await go(`fail-check-${kind}`, 1280, 800);
    const c = checkFail(kind);
    check((await q('h1')) === c.title && /alert/.test(await run(`document.querySelector('.fr-why').getAttribute('role')`)), `[firstrun check fail ${kind}] titled "${c.title}", cause and advice in one alert`);
    check((await q('.fr-primary')) === ACTION_LABEL[c.primary] && (await count('.fr-primary')) === 1 && (await count('.fr-quiet')) === 0, `[firstrun check fail ${kind}] one primary "${ACTION_LABEL[c.primary]}", no quiet button`);
    check(await run(`document.activeElement === document.querySelector('.fr-primary')`), `[firstrun check fail ${kind}] focus is on the primary`);
    check((await count('.fr-st')) === 5 && (await count('.fr-st.bad')) === 1 && (await run(`document.querySelector('.fr-seg.bad span')?.textContent`)) === 'Check', `[firstrun check fail ${kind}] the rows stay in view, one failed, the Check segment is red`);
    check(await noSideways(), `[firstrun check fail ${kind}] no sideways scroll`);
  }
  await go('fail-check-diskLow', 1280, 800);
  check(/about 4 GB and found 1\.2 GB/.test(await q('.fr-why .what')), '[firstrun check fail diskLow] says what was found against the 4 GB needed');
  await clickText(ACTION_LABEL.checkAgain);
  await sleep(500);
  check((await q('.fr-primary')) === ACTION_LABEL.checkAgain && (await count('.fr-st')) === 5, '[firstrun check fail diskLow] Check again re-runs the check');
  await go('fail-check-osTooOld', 1280, 800);
  await clickText(ACTION_LABEL.closeApp);
  check((await calls()).includes('closeApp'), '[firstrun check fail osTooOld] Close JARVIS asks the shell to close');
  await shot('firstrun-check-fail-1280');

  // ---- Docker: detecting, consent, self-install, download, cancel ----
  await go('docker-detecting', 1280, 800);
  check((await q('h1')) === DOCKER.detecting && (await count('.fr-card button')) === 0, '[firstrun docker detecting] "Looking for Docker Desktop" with no button once detection runs long');
  await go('docker-consent', 1280, 800);
  const c = DOCKER.consent;
  check((await q('h1')) === c.title && (await count('.fr-fact')) === 3 && (await q('.fr-foot')) === DOCKER.sizeUnknown, '[firstrun docker consent] title, three facts, and the footnote without a size');
  check(!/\b\d+\s?MB\b/.test(await run(`document.body.innerText`)), '[firstrun docker consent] no download size is shown before the shell knows it');
  check((await buttons()).join('|') === `${c.primary}|${c.quiet}`, '[firstrun docker consent] one primary "Install Docker Desktop" and one quiet "I\'ll install it myself"');
  await clickText(c.quiet);
  await sleep(500);
  check((await q('h1')) === DOCKER.selfInstall.title && (await calls()).includes('openDownloadPage'), '[firstrun docker selfinstall] "I\'ll install it myself" opens the download page and shows the wait screen');
  check((await buttons()).join('|') === `${DOCKER.selfInstall.primary}|${DOCKER.selfInstall.quiet}`, '[firstrun docker selfinstall] one primary, one quiet');
  await clickText(DOCKER.selfInstall.primary);
  check((await calls()).filter((x) => x === 'openDownloadPage').length === 2, '[firstrun docker selfinstall] "Open the download page again" opens it again');
  await shot('firstrun-docker-selfinstall-1280');
  await clickText(DOCKER.selfInstall.quiet);
  await sleep(400);
  check((await q('h1')) === c.title, '[firstrun docker selfinstall] "Use the automatic install instead" returns to the consent');
  await clickText(c.primary);
  await sleep(1500);
  check((await q('h1')) === DOCKER.downloading.title && (await calls()).includes('installStart'), '[firstrun docker download] Install Docker Desktop starts the download');
  check((await run(`document.querySelector('.fr [role=progressbar]').getAttribute('aria-valuenow')`)) === '38' && /228 of 600 MB/.test(await q('.prg-detail')) && /left/.test(await q('.prg-eta')), '[firstrun docker download] measured percent, "228 of 600 MB" and time left');
  check((await run(`[...document.querySelectorAll('.fr-mini .p')].map((p) => p.className.replace('p ', '')).join()`)) === 'cur,later,later', '[firstrun docker download] the timeline is on Download');
  check((await count('.prg-cancel')) === 1 && (await count('.fr-primary')) === 0, '[firstrun docker download] Cancel is the only action while downloading');
  await clickText('Cancel');
  await sleep(1500);
  check((await q('h1')) === c.title && (await calls()).includes('installCancel'), '[firstrun docker download] Cancel stops the download and returns to the consent');
  // Enter anywhere in the card presses the primary
  await run(`document.querySelector('.fr-lead').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
  await sleep(1500);
  check((await q('h1')) === DOCKER.downloading.title, '[firstrun docker consent] Enter inside the card presses the primary');

  await go('docker-downloading', 1280, 800);
  check((await q('.fr-foot')) === DOCKER.downloading.foot && /Docker Desktop installer/.test(await q('.prg-label')), '[firstrun docker downloading] label and the "connection drops" footnote');
  await shot('firstrun-docker-downloading-1280');

  // ---- Installing: the permission notice, no cancel ----
  await go('docker-installing', 1280, 800);
  const n = DOCKER.installing.notice.windows;
  check((await q('.fr-note')) === `${n.head}${n.body}` && (await run(`document.querySelector('.fr-note').getAttribute('role')`)) === 'status', '[firstrun docker installing] the Windows permission notice is a status');
  check((await count('.fr-card button')) === 0 && (await count('.prg-cancel')) === 0, '[firstrun docker installing] there is no button at all: an install cannot be cancelled safely');
  check((await run(`document.querySelector('.fr [role=progressbar]').hasAttribute('aria-valuenow')`)) === false && /usually takes a few minutes/.test(await q('.prg-detail')), '[firstrun docker installing] the bar has no invented percent');
  check((await run(`[...document.querySelectorAll('.fr-mini .p')].map((p) => p.className.replace('p ', '')).join()`)) === 'done,cur,later', '[firstrun docker installing] the timeline is on Install');
  await shot('firstrun-docker-installing-1280');

  // ---- Restart: countdown, Later, Close ----
  await go('docker-restart', 1280, 800);
  check((await q('h1')) === DOCKER.restart.title && (await q('.fr-foot')) === DOCKER.restart.foot && (await buttons()).join('|') === `${DOCKER.restart.primary}|${DOCKER.restart.quiet}`, '[firstrun docker restart] title, footnote, Restart now and Later');
  await clickText(DOCKER.restart.primary);
  await sleep(300);
  check(/^Restarting in 1[45] s$/.test(await q('.fr-primary')) && (await run(`document.querySelector('.fr-primary').disabled`)) && (await count('.fr-quiet')) === 0, '[firstrun docker restart] Restart now becomes a disabled "Restarting in 15 s" and Later goes');
  check((await calls()).filter((x) => x === 'restartComputer').length === 1, '[firstrun docker restart] the shell was asked to restart once');
  const t1 = await q('.fr-primary');
  await sleep(2300);
  check((await q('.fr-primary')) !== t1, '[firstrun docker restart] the countdown ticks down');
  await shot('firstrun-docker-restarting-1280');
  await go('docker-restart', 1280, 800);
  await clickText(DOCKER.restart.quiet);
  await sleep(300);
  check((await q('h1')) === DOCKER.restart.deferred.title && (await buttons()).join('|') === `${DOCKER.restart.primary}|${DOCKER.restart.deferred.quiet}`, '[firstrun docker restart] Later shows "Restart when you\'re ready" with Restart now and Close JARVIS');
  await clickText(DOCKER.restart.deferred.quiet);
  check((await calls()).includes('closeApp'), '[firstrun docker restart] Close JARVIS asks the shell to close');
  await go('docker-restart-later', 1280, 800);
  check((await q('h1')) === DOCKER.restart.deferred.title && (await q('.fr-lead')) === DOCKER.restart.deferred.lead, '[firstrun docker restart-later] opens on the deferred screen');
  await clickText(DOCKER.restart.primary);
  await sleep(300);
  check((await calls()).includes('restartComputer') && /Restarting in/.test(await q('.fr-primary')), '[firstrun docker restart-later] Restart now works from the deferred screen');
  await go('docker-restart', 1280, 800);
  await shot('firstrun-docker-restart-1280');

  // ---- Waiting ----
  await go('docker-waiting', 1280, 800);
  check((await q('h1')) === DOCKER.starting.title && (await count('.fr-card button')) === 0 && /^Still working \(\d:\d\d\)$/.test(await q('.prg-detail')), '[firstrun docker waiting] "Starting Docker Desktop", an elapsed counter and no button');
  check((await run(`document.querySelector('.fr [role=progressbar]').hasAttribute('aria-valuenow')`)) === false && (await run(`[...document.querySelectorAll('.fr-mini .p')].map((p) => p.className.replace('p ', '')).join()`)) === 'done,done,cur', '[firstrun docker waiting] no invented percent; the timeline is on Start');
  const e1 = await q('.prg-detail');
  await sleep(2200);
  check((await q('.prg-detail')) !== e1, '[firstrun docker waiting] the elapsed time keeps ticking');

  // ---- Database setup, slow, resumed, ready ----
  await go('db', 1280, 800);
  check((await q('h1')) === DATABASE.title && (await q('.prg-label')) === DATABASE.box.database && /^About \d+%$/.test(await q('.prg-figure')), '[firstrun db] title, "Starting your private database" and an honest estimate');
  check(JSON.stringify(await run(`[...document.querySelectorAll('.fr-st')].map((r) => r.className.replace('fr-st ', ''))`)) === JSON.stringify(['done', 'cur', 'later']) && JSON.stringify(await run(`[...document.querySelectorAll('.fr-st > span:first-of-type')].map((r) => r.textContent)`)) === JSON.stringify(['Docker', 'Private database', "JARVIS's engine"]), '[firstrun db] three rows: Docker done, Private database current, JARVIS\'s engine later');
  check(!(await exists('.fr-step-note')) && (await journeyNow()) === 'Database', '[firstrun db] no hint while it goes normally; the journey is on Database');
  await go('db-slow', 1280, 800);
  check(/^This is taking longer than usual\. Still working \(\d:\d\d\)\.$/.test(await q('.fr-step-note')), '[firstrun db-slow] the neutral hint with elapsed time');
  await go('db-resumed', 1280, 800);
  check((await q('.fr-step-note')) === DATABASE.resumed, '[firstrun db-resumed] "Picking up where we left off."');
  await shot('firstrun-db-resumed-1280');
  await go('ready', 1280, 800);
  await sleep(3500);
  check((await q('.prg-label')) === 'Ready' && (await q('.prg-figure')) === '100%' && (await count('.fr-st.done')) === 3, '[firstrun ready] "Ready" at 100% with every row done');
  check(await run(`[...document.querySelectorAll('.fr-seg')].every((s) => s.classList.contains('done'))`) && (await calls()).includes('complete') === false, '[firstrun ready] every journey segment is done (the preview does not write the marker)');
  await shot('firstrun-ready-1280');

  // ---- Existing data: Found your JARVIS data, the adopted database, the login failure ----
  const dataNote = () => q('.fr-step-note');
  await go('found', 1280, 800);
  check((await q('h1')) === FOUND.title && (await q('.fr-lead')) === FOUND.lead && (await q('.fr-foot')) === FOUND.foot, '[firstrun found] title, lead and the "Nothing leaves this PC." footnote');
  check((await journeyNow()) === 'Check' && (await count('.fr-seg')) === 5, '[firstrun found] the journey stays five segments with Check current');
  check((await count('.fr-fact')) === 3 && (await q('.fr-fact .fr-path')) === 'D:\\Coding\\jarvis' && (await run(`getComputedStyle(document.querySelector('.fr-path')).fontFamily`)).length > 0, '[firstrun found] three facts, the first showing the folder path in mono');
  check((await buttons()).join('|') === `${FOUND.primary}|${FOUND.quiet}` && (await count('.fr-primary')) === 1 && (await count('.fr-quiet')) === 1, '[firstrun found] one primary and one quiet button, in that order');
  check(await run(`getComputedStyle(document.querySelector('.fr-quiet')).color !== getComputedStyle(document.querySelector('.fr-primary')).color && !document.querySelector('.fr-quiet').classList.contains('fr-primary')`), '[firstrun found] the quiet action is not styled as a second primary');
  await press('Tab', 'Tab', 9);
  check((await focusedText()) === FOUND.quiet, '[firstrun found] Tab goes from the primary to "Start fresh instead"');
  await shot('firstrun-found-1280');
  // each button is clicked in the fake shell: it stores the choice, then moves on to Docker
  await go('found', 1280, 800);
  await clickText(FOUND.primary);
  await sleep(700);
  check((await calls()).includes('chooseData:adopt'), '[firstrun found] "Use my existing JARVIS data" stores "adopt"');
  check((await q('h1')) !== FOUND.title && (await journeyNow()) !== 'Check', '[firstrun found] and moves on past the Check phase (Docker, or straight to Database as the fake shell has Docker running)');
  check(!(await calls()).includes('chooseData:fresh'), '[firstrun found] adopting never also chooses fresh');
  await go('found', 1280, 800);
  await clickText(FOUND.quiet);
  await sleep(700);
  check((await calls()).includes('chooseData:fresh') && !(await calls()).includes('chooseData:adopt') && (await q('h1')) !== FOUND.title && (await journeyNow()) !== 'Check', '[firstrun found] "Start fresh instead" stores "fresh" and continues to Docker, with no confirmation');
  await go('found', 1280, 800);
  await run(`document.querySelector('.fr-lead').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
  await sleep(700);
  check((await calls()).includes('chooseData:adopt'), '[firstrun found] Enter in the card presses the primary (adopts)');
  // long path: wraps, never truncated, no sideways scroll at 390
  await go('found-long-path', 390, 844);
  check(await noSideways() && await run(`(() => { const p = document.querySelector('.fr-path'); return p.scrollWidth <= p.clientWidth + 1 && p.textContent.length >= 100 && getComputedStyle(p).textOverflow !== 'ellipsis'; })()`), '[firstrun found] a 100-character path wraps at 390: no sideways scroll, never truncated');
  check(await run(`[...document.querySelectorAll('.fr-actions .fr-btn')].every((b) => b.getBoundingClientRect().width >= document.querySelector('.fr-card').getBoundingClientRect().width * 0.7)`), '[firstrun found] at 390 the actions stack full width');
  await shot('firstrun-found-long-path-390');
  await go('db-adopted', 1280, 800);
  check((await q('h1')) === DATABASE.titleAdopted && (await dataNote()) === DATABASE.adopted && (await count('.fr-step-note')) === 1 && (await journeyNow()) === 'Database', '[firstrun db-adopted] "Opening your private database" with "Picking up your JARVIS data." (and only that note)');
  await go('found-failed', 1280, 800);
  const lf = bootFail('dataLoginFailed');
  check((await q('h1')) === lf.title && (await q('.fr-why .what')) === lf.cause && (await q('.fr-why .do')) === lf.todo && (await run(`document.querySelector('.fr-why').getAttribute('role')`)) === 'alert', '[firstrun found-failed] "Couldn\'t open your JARVIS data", cause and advice in one alert');
  check((await buttons()).slice(0, 2).join('|') === `${ACTION_LABEL.startFresh}|${ACTION_LABEL.retry}` && (await count('.fr-primary')) === 1 && await run(`document.activeElement === document.querySelector('.fr-primary')`), '[firstrun found-failed] the primary is "Start fresh instead" with focus; "Try again" is quiet');
  check((await run(`document.querySelector('.fr-seg.bad span')?.textContent`)) === 'Database', '[firstrun found-failed] the Database segment is red');
  await press('Tab', 'Tab', 9);
  check((await focusedText()) === ACTION_LABEL.retry, '[firstrun found-failed] Tab goes primary, then Try again');
  await clickText(ACTION_LABEL.retry);
  await sleep(1500);
  check((await run(`window.__bootRetries`)) === 1 && !(await calls()).some((x) => x.startsWith('chooseData')) && (await exists('.prg-running')), '[firstrun found-failed] Try again retries the same attempt without choosing anything');
  await go('found-failed', 1280, 800);
  await clickText(ACTION_LABEL.startFresh);
  await sleep(1500);
  check((await calls()).includes('chooseData:fresh') && (await run(`window.__bootRetries`)) === 1 && !(await exists('[role=alert]')) && (await q('h1')) === DATABASE.title, '[firstrun found-failed] "Start fresh instead" stores "fresh", retries the boot, and the step goes back to "Setting up your private database"');
  await shot('firstrun-found-failed-1280');
  await go('found-failed', 390, 844);
  check(await noSideways(), '[firstrun found-failed] no sideways scroll at 390');
  await shot('firstrun-found-failed-390');

  // ---- one failure component, every kind ----
  const kinds = [
    ...types.DOCKER_FAIL_KINDS.map((k) => ['docker', k, DOCKER_FAIL[k], 'Docker']),
    ...['dockerMissing', 'dockerTimeout', 'composeFailed', 'databaseTimeout', 'noRepoRoot', 'engineSpawn', 'engineExited', 'dataLoginFailed', 'internal'].map((k) => ['boot', k, bootFail(k), 'Database']),
  ];
  for (const [src, kind, c, seg] of kinds) {
    for (const [w, h] of [[1280, 800], [390, 844]]) {
      await go(`fail-${kind}`, w, h);
      const tag = `[firstrun fail ${src} ${kind} ${w}]`;
      check((await q('h1')) === c.title, `${tag} titled "${c.title}"`);
      check((await q('.fr-why .what')) === c.cause && (await q('.fr-why .do')) === c.todo && (await run(`document.querySelector('.fr-why').getAttribute('role')`)) === 'alert', `${tag} cause and what-to-do in one alert`);
      check(!BANNED.test(`${c.title} ${c.cause} ${c.todo}`), `${tag} no technical words in the headline or sentences`);
      const want = c.quiet ? `${ACTION_LABEL[c.primary]}|${ACTION_LABEL[c.quiet]}` : ACTION_LABEL[c.primary];
      check((await run(`[...document.querySelectorAll('.fr-actions button')].map((b) => b.textContent.trim()).join('|')`)) === want && (await count('.fr-primary')) === 1, `${tag} one primary${c.quiet ? ' and one quiet button' : ' and nothing else'}: ${want}`);
      check(await run(`document.activeElement === document.querySelector('.fr-primary')`), `${tag} focus moves to the primary`);
      check((await run(`document.querySelector('.fr-seg.bad span')?.textContent`)) === seg, `${tag} the ${seg} segment is red`);
      check(await noSideways(), `${tag} no sideways scroll`);
      check((await run(`document.querySelector('.fr-link').getAttribute('aria-expanded')`)) === 'false' && (await count('.fr-detail-body')) === 0, `${tag} Details is collapsed`);
      if (w === 1280 && ['adminDeclined', 'dockerTimeout', 'virtualizationOff', 'restartDeclined', 'unsupportedMac'].includes(kind)) await shot(`firstrun-fail-${kind}-1280`);
      if (w === 390 && ['adminDeclined', 'virtualizationOff'].includes(kind)) await shot(`firstrun-fail-${kind}-390`);
    }
  }

  // ---- failure behaviours ----
  await go('fail-adminDeclined', 1280, 800);
  check(await run(`getComputedStyle(document.querySelector('.fr-why .what')).color === getComputedStyle(document.querySelector('h1')).color`), '[firstrun fail] the cause is body text, not red');
  await press('Tab', 'Tab', 9);
  check((await focusedText()) === ACTION_LABEL.selfInstall, '[firstrun fail] Tab goes primary, then the quiet button');
  await press('Tab', 'Tab', 9);
  check((await focusedText()) === 'Details', '[firstrun fail] then Details');
  await press('Tab', 'Tab', 9);
  check((await focusedText()) === 'Copy details', '[firstrun fail] then Copy details');
  await run(`[...document.querySelectorAll('.fr-link')][0].click()`);
  await sleep(200);
  check((await exists('.fr-detail-body pre')) && /canceled by the user/.test(await q('.fr-detail-body pre')) && (await reach('.fr-detail-body')) === 'ok', '[firstrun fail] Details opens the raw message, visible');
  await run(`[...document.querySelectorAll('.fr-link')][1].click()`);
  await sleep(200);
  const copied = await run(`window.__frCopied`);
  check(/Step: docker/.test(copied) && /Problem: adminDeclined/.test(copied) && !/token|password|secret/i.test(copied) && (await q('.fr-details')).includes('Copied'), '[firstrun fail] Copy details copies the step, the kind and the message, and says "Copied"');
  await shot('firstrun-fail-details-1280');
  await clickText(ACTION_LABEL.retry);
  await sleep(1500);
  check((await calls()).includes('installStart') && (await q('h1')) === DOCKER.downloading.title, '[firstrun fail] Try again runs the install again without flashing the old failure');
  await go('fail-adminDeclined', 1280, 800);
  await clickText(ACTION_LABEL.selfInstall);
  await sleep(400);
  check((await q('h1')) === DOCKER.selfInstall.title && (await calls()).includes('openDownloadPage'), '[firstrun fail] "I\'ll install it myself" is the one fallback');
  await go('fail-virtualizationOff', 1280, 800);
  await run(`[...document.querySelectorAll('.fr-link')][0].click()`);
  await sleep(200);
  check((await count('.fr-detail-body ol li')) === 3 && (await count('.fr-primary')) === 1 && (await q('.fr-primary')) === ACTION_LABEL.retry, '[firstrun fail virtualizationOff] the plain steps are under Details, and the primary is Try again (no help-page button)');
  await shot('firstrun-fail-virtualization-details-1280');
  await go('fail-restartDeclined', 1280, 800);
  await clickText(ACTION_LABEL.restartNow);
  await sleep(300);
  check((await calls()).includes('restartComputer'), '[firstrun fail restartDeclined] Restart now asks the shell to restart');
  await go('fail-unsupportedMac', 1280, 800);
  check((await run(`[...document.querySelectorAll('.fr-actions button')].map((b) => b.textContent.trim()).join('|')`)) === ACTION_LABEL.openPage, '[firstrun fail unsupportedMac] only "Open the download page"');
  await go('fail-dockerTimeout', 1280, 800);
  await clickText(ACTION_LABEL.retry);
  await sleep(1500);
  check((await run(`window.__bootRetries`)) === 1 && !(await exists('[role=alert]')) && (await exists('.prg-running')), '[firstrun fail boot] Try again calls retry_boot once and the database setup runs again');
  await go('fail-internal', 840, 500);
  await run(`[...document.querySelectorAll('.fr-link')][0].click()`);
  await sleep(200);
  check(await noSideways() && (await count('.fr-primary')) === 1, '[firstrun fail internal] at 840x500 with Details open there is no sideways scroll and the primary is still there');

  // ---- one status region, not live per tick ----
  await go('docker-consent', 1280, 800);
  check((await count('.fr > [role=status]')) === 1, '[firstrun a11y] a single status region announces stage changes');
  check((await run(`document.querySelector('.fr-card').tagName === 'SECTION' && document.querySelector('main') !== null && document.querySelector('section[aria-labelledby=fr-title] h1#fr-title') !== null`)), '[firstrun a11y] a main landmark, a section named by its h1');

  // ---- motion ----
  await motion('no-preference');
  await go('welcome', 1280, 800);
  check(await run(`getComputedStyle(document.querySelector('.fr-word')).animationName === 'fr-sweep'`), '[firstrun motion] with motion allowed the wordmark sweeps');
  await go('docker-installing', 1280, 800);
  check(await run(`getComputedStyle(document.querySelector('.prg-unk .prg-fill')).animationName === 'prg-slide'`), '[firstrun motion] with motion allowed an unknown wait slides');
  await motion('reduce');
  await go('welcome', 1280, 800);
  check(await run(`getComputedStyle(document.querySelector('.fr-word')).animationName === 'none' && getComputedStyle(document.querySelector('.fr-hero')).animationName === 'none'`), '[firstrun motion] with reduced motion the sweep and the fade-in are off');
  await go('docker-installing', 1280, 800);
  check(await run(`getComputedStyle(document.querySelector('.prg-unk .prg-fill')).animationName === 'none'`) && /usually takes a few minutes/.test(await q('.prg-detail')) && (await count('.fr-note')) === 1, '[firstrun motion] with reduced motion the wait is a still striped bar and the words still show');
  await go('docker-waiting', 1280, 800);
  const r1 = await q('.prg-detail');
  await sleep(2200);
  check((await q('.prg-detail')) !== r1, '[firstrun motion] with reduced motion the elapsed time still updates');
  await shot('firstrun-reduced-motion-1280');
  await motion('no-preference');
}
