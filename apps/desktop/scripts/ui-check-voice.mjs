/**
 * Voice panel checks for ui-check.mjs: the "Speaking voice" section (engine cards, the three setup steps, voice chips) and the shared progress box.
 * Driven by the fixtures in src/preview-voice.tsx (?screen=voice&vp=<state>); the sidecar there is a scripted fake and window.__vp records what the
 * panel would send. Run on its own with:  VP_ONLY=1 node apps/desktop/scripts/ui-check.mjs
 */
export default async function voiceChecks(ctx) {
  const { send, run, shot, sleep, open, check, reachable } = ctx;
  const key = async (k, code, vk, modifiers = 0) => { await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers }); };
  // VP_CHECKS=3,4 runs only those numbered sections (a quick loop, and for proving a check fails on a broken build).
  const only = process.env.VP_CHECKS ? process.env.VP_CHECKS.split(',') : null;
  const on = (n) => !only || only.includes(n);
  const q = (sel) => JSON.stringify(sel);
  const exists = (sel) => run(`!!document.querySelector(${q(sel)})`);
  const count = (sel) => run(`document.querySelectorAll(${q(sel)}).length`);
  const raw = (sel) => run(`document.querySelector(${q(sel)})?.textContent ?? ''`);
  /** Text as a person reads it: the no-break spaces inside sizes count as spaces. */
  const text = async (sel) => (await raw(sel)).replace(/\u00a0/g, ' ');
  const click = (sel) => run(`document.querySelector(${q(sel)})?.click()`);
  const clickText = (scope, t) => run(`[...document.querySelectorAll(${q(scope)})].find((b) => b.textContent.trim().startsWith(${JSON.stringify(t)}))?.click()`);
  /** A click the way a person makes it (a real mouse press), for things the browser only allows after one, like copying. */
  const realClick = async (sel) => { const r = await run(`(() => { const b = document.querySelector(${q(sel)}); b.scrollIntoView({ block: 'center', behavior: 'instant' }); const x = b.getBoundingClientRect(); return [x.left + x.width / 2, x.top + x.height / 2]; })()`); await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r[0], y: r[1], button: 'left', clickCount: 1 }); await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r[0], y: r[1], button: 'left', clickCount: 1 }); };
  const sent = () => run(`window.__vp.sent`);
  const vp = async (state, w = 840, extra = '', h = 1000) => { await open(`screen=voice&vp=${state}${extra}`, w, h); await sleep(250); };
  const noSide = () => run(`document.documentElement.scrollWidth <= innerWidth + 1 && [...document.querySelectorAll('.content, .voice-panel, .vp-root')].every((e) => e.scrollWidth <= e.clientWidth + 1)`);
  const verdict = (sel) => run(`(() => { const el = document.querySelector(${q(sel)}); if (!el) return 'missing ' + ${q(sel)}; el.scrollIntoView({ block: 'center', behavior: 'instant' }); return (${reachable})(el); })()`);
  /** Contrast of an element's text on what is really behind it: every translucent layer up the tree is composited over the page, colours read through a canvas so any CSS colour syntax works. */
  const contrast = (sel) => run(`(() => {
    const cv = document.createElement('canvas'); cv.width = cv.height = 1; const cx = cv.getContext('2d', { willReadFrequently: true });
    const rgba = (c) => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = '#000'; cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); const d = cx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
    const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    const L = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
    const els = [...document.querySelectorAll(${q(sel)})];
    if (!els.length) return -1;
    let worst = 99;
    for (const el of els) {
      const layers = []; for (let e = el; e; e = e.parentElement) { const c = rgba(getComputedStyle(e).backgroundColor); if (c[3] > 0) layers.push(c); if (c[3] >= 1) break; }
      let bg = [11, 16, 24]; for (const c of layers.reverse()) bg = [0, 1, 2].map((i) => c[i] * c[3] + bg[i] * (1 - c[3]));
      const fg = rgba(getComputedStyle(el).color); const fgc = [0, 1, 2].map((i) => fg[i] * fg[3] + bg[i] * (1 - fg[3]));
      const a = L(fgc), b = L(bg); worst = Math.min(worst, (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05));
    }
    return Math.round(worst * 100) / 100;
  })()`);

  // ---- 1. the section is visible, inside the panel, not clipped, nothing sideways (840 and 390) ----
  if (on('1')) {
  for (const w of [840, 390]) {
    const tag = `[voice ${w}]`;
    for (const state of ['not-installed', 'ready-chosen']) {
      await vp(state, w);
      check(await exists('.voice-panel .vp-root'), `${tag} ${state}: the "Speaking voice" section is inside the Voice panel`);
      check(/Speaking voice/.test(await text('.vp-title')), `${tag} ${state}: it is titled "Speaking voice"`);
      const v = await verdict('.vp-title');
      check(v === 'ok', `${tag} ${state}: the title is visible and reachable after scrolling the panel${v === 'ok' ? '' : ' -> ' + v}`);
      const inside = await run(`(() => { const p = document.querySelector('.voice-panel').getBoundingClientRect(); const r = document.querySelector('.vp-root').getBoundingClientRect(); return r.left >= p.left - 1 && r.right <= p.right + 1; })()`);
      check(inside, `${tag} ${state}: the section is not clipped on the sides by the panel`);
      // the whole section can be reached by scrolling the panel: its last control is clickable once scrolled to
      const last = await run(`(() => { const el = [...document.querySelectorAll('.vp-root button')].filter((b) => b.offsetParent).pop(); el.scrollIntoView({ block: 'center', behavior: 'instant' }); return (${reachable})(el); })()`);
      check(last === 'ok', `${tag} ${state}: the last button in the section is reachable (not cut off by the panel's own scroll)${last === 'ok' ? '' : ' -> ' + last}`);
      check(await noSide(), `${tag} ${state}: no sideways scroll in the page, panel or section`);
      const cut = await run(`(() => { const r = document.querySelector('.vp-root'); const b = r.getBoundingClientRect(); const out = [...r.querySelectorAll('*')].filter((e) => { const x = e.getBoundingClientRect(); return x.height > 0 && x.bottom > b.bottom + 1; }); return r.scrollHeight <= r.clientHeight + 1 && out.length === 0 ? 'ok' : 'cut off by the section itself: ' + out.slice(0, 3).map((e) => e.className || e.tagName).join(','); })()`);
      check(cut === 'ok', `${tag} ${state}: nothing in the section is cut off by the section's own edge${cut === 'ok' ? '' : ' -> ' + cut}`);
    }
  }

  }
  // ---- 2. engine cards: a radio group, arrows move and select, Piper first ----
  if (on('2')) {
  await vp('not-installed', 840, '&open=0');
  const checkedCards = () => run(`[...document.querySelectorAll('.vp-cards [role=radio]')].map((c) => c.getAttribute('aria-checked') + ':' + c.textContent.trim().slice(0, 6))`);
  check(await run(`document.querySelector('.vp-cards').getAttribute('role') === 'radiogroup' && !!document.querySelector('.vp-cards').getAttribute('aria-label')`), 'the engine cards are a named radio group');
  let cards = await checkedCards();
  check(cards.filter((c) => c.startsWith('true')).length === 1 && cards[0].startsWith('true'), `exactly one card is checked and it is Piper by default (${cards.join(' | ')})`);
  await run(`document.querySelector('.vp-cards [role=radio][aria-checked=true]').focus()`);
  await key('ArrowRight', 'ArrowRight', 39);
  await sleep(150);
  cards = await checkedCards();
  check(cards.filter((c) => c.startsWith('true')).length === 1 && cards[1].startsWith('true'), `ArrowRight moves the selection to Pocket, still exactly one checked (${cards.join(' | ')})`);
  check(await run(`document.activeElement === document.querySelectorAll('.vp-cards [role=radio]')[1]`), 'focus follows the selection');
  await key('ArrowLeft', 'ArrowLeft', 37);
  await sleep(150);
  cards = await checkedCards();
  check(cards.filter((c) => c.startsWith('true')).length === 1 && cards[0].startsWith('true'), `ArrowLeft moves it back to Piper (${cards.join(' | ')})`);
  check(await run(`[...document.querySelectorAll('.vp-cards [role=radio]')].filter((c) => c.tabIndex === 0).length === 1`), 'only the checked card is in the tab order (roving tabindex)');

  }
  // ---- 3. choosing Pocket opens the steps and changes nothing ----
  if (on('3')) {
  await vp('not-installed', 840, '&open=0');
  check(!(await exists('.vp-steps')), 'with Piper chosen, the setup steps are closed');
  await run(`document.querySelectorAll('.vp-cards [role=radio]')[1].click()`);
  await sleep(250);
  check(await exists('.vp-steps') && (await count('.vp-step')) === 3, 'choosing Pocket opens the three setup steps');
  check(!(await sent()).some((m) => m.type === 'set_tts'), 'choosing the Pocket card does not switch the engine (no set_tts sent)');
  check(/Piper, built in/.test(await text('.vp-summary')), 'the summary still says Piper is the voice');
  const accent = await run(`(() => { const c = [...document.querySelectorAll('.vp-card')].map((e) => ({ id: e.textContent.trim().slice(0, 5), inUse: e.classList.contains('in-use'), open: e.getAttribute('aria-checked') === 'true', border: getComputedStyle(e).borderTopColor, shadow: getComputedStyle(e).boxShadow !== 'none', chip: e.querySelector('.vp-chip').textContent })); return c; })()`);
  check(accent[0].inUse && !accent[1].inUse && accent[1].open && accent[0].chip === 'In use' && accent[0].border !== accent[1].border && accent[0].shadow && !accent[1].shadow, `the accent is on the engine in use (Piper), not on the card that is open (Pocket) (${accent.map((a) => a.id + ':' + a.border + (a.shadow ? '+glow' : '')).join(' | ')})`);
  const marks = await run(`[...document.querySelectorAll('.vp-card')].map((e) => ({ live: e.querySelector('.vp-radio').classList.contains('live'), dot: getComputedStyle(e.querySelector('.vp-radio')).backgroundImage.includes('gradient'), chev: getComputedStyle(e.querySelector('.vp-chev')).transform, open: e.getAttribute('aria-checked') === 'true' }))`);
  check(marks[0].live && marks[0].dot && !marks[1].live && !marks[1].dot && marks[1].open && marks[1].chev === 'none' && marks[0].chev !== 'none', `the radio dot says what is IN USE (Piper) and a chevron says which card is open (Pocket), so the two never contradict (${JSON.stringify(marks)})`);
  await vp('active', 840);
  const marks2 = await run(`[...document.querySelectorAll('.vp-card')].map((e) => e.querySelector('.vp-radio').classList.contains('live'))`);
  check(marks2[0] === false && marks2[1] === true, 'when Pocket is the voice the filled dot moves to Pocket');
  const accent2 = await run(`[...document.querySelectorAll('.vp-card')].map((e) => e.classList.contains('in-use'))`);
  check(accent2[0] === false && accent2[1] === true, 'when Pocket is the voice, the accent moves to the Pocket card');
  await shot('voice-pocket-opened');

  }
  // ---- 4. one primary button per state ----
  if (on('4')) {
  const PRIMARIES = { 'not-installed': 1, 'cannot-install': 0, 'installing-estimate': 0, 'installing-unknown': 0, 'install-error': 1, 'choose-model-roomy': 1, 'choose-model-low-ram': 1, 'downloading-0': 0, 'downloading-42': 0, 'download-offline-error': 1, 'download-cancelled-resume': 1, verifying: 0, 'ready-pick-voice': 0, 'voice-preparing-sample': 1, 'voice-playing': 1, 'ready-chosen': 1, 'pending-switch': 0, active: 0, 'fallback-notice': 1, 'remove-confirm': 0, 'removed-freed': 1, 'active-change-voice': 0, 'not-installed-low-ram': 1 };
  const bad = [];
  for (const [state, want] of Object.entries(PRIMARIES)) {
    await vp(state, 840);
    const got = await count('.vp-root button.primary');
    if (got !== want) bad.push(`${state}: ${got} (want ${want})`);
    const panel = await count('.voice-panel button.primary');
    if (panel > 1) bad.push(`${state}: ${panel} filled buttons in the whole Voice panel`);
  }
  check(bad.length === 0, `every state has exactly the one primary button the design table gives it (${Object.keys(PRIMARIES).length} states)${bad.length ? ' -> ' + bad.join('; ') : ''}`);
  await vp('cannot-install', 840);
  check(!(await run(`[...document.querySelectorAll('.vp-root button')].some((b) => /^Install/.test(b.textContent))`)), 'when the add-on cannot be installed here there is no Install button');
  check(/Run this command once, then reopen JARVIS/.test(await text('.vp-step.now')) && /setup\.ps1 -Voice -Pocket/.test(await text('.vp-cmd code')), 'the one sentence says what to do, and the command is shown in a box');
  check(await run(`/mono|consolas|cascadia|courier/i.test(getComputedStyle(document.querySelector('.vp-cmd code')).fontFamily)`), 'the command is set in a monospace font');
  await send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
  check((await text('.vp-copy')) === 'Copy command', 'its button reads "Copy command"');
  await realClick('.vp-copy');
  await sleep(400);
  check((await text('.vp-copy')) === 'Copied', 'and after pressing it, "Copied"');
  await vp('install-error', 840);
  check(/One more free tool is needed first/.test(await text('.prg-message')) && !/uv/.test(await text('.prg-message')), 'a missing tool is explained in plain words, without the jargon');
  check((await text('.prg-label')) === "Couldn't install the add-on" && !(await exists('.prg-figure')) && !/%/.test(await text('.prg')), 'a failed install is titled as failed, with no percentage over the red bar');
  check(await run(`(() => { const box = document.querySelector('.vp-cmd'); const code = box.querySelector('code'); return !!box.querySelector('.vp-copy') && code.getBoundingClientRect().left + parseFloat(getComputedStyle(code).paddingLeft) - box.getBoundingClientRect().left >= 16; })()`), 'the copy button is inside the command box and the command does not touch its left edge');
  check((await text('.vp-cmd code')).includes('winget') && (await text('.vp-copy')) === 'Copy command', 'with the command to fix it in a copyable box');
  check(await run(`document.querySelector('.vp-copy').classList.contains('primary') && document.querySelector('.prg-retry').classList.contains('ghost') && document.querySelectorAll('.vp-root button.primary').length === 1`), 'Copy command is the main action and Try again is secondary');

  }
  // ---- 5. the progress box: role, numbers, words, and a throttled live region ----
  if (on('5')) {
  await vp('downloading-42', 840);
  const pb = await run(`(() => { const b = document.querySelector('.prg-bar'); return { role: b?.getAttribute('role'), now: b?.getAttribute('aria-valuenow'), min: b?.getAttribute('aria-valuemin'), max: b?.getAttribute('aria-valuemax'), text: b?.getAttribute('aria-valuetext'), by: b?.getAttribute('aria-labelledby'), label: document.getElementById(b?.getAttribute('aria-labelledby') ?? 'x')?.textContent }; })()`);
  check(pb.role === 'progressbar' && pb.min === '0' && pb.max === '100' && pb.now === '42', `the bar is a progressbar with valuenow 42 (${JSON.stringify([pb.role, pb.now])})`);
  check(/42 percent/.test(pb.text ?? '') && /92 of 219 megabytes/.test(pb.text ?? '') && /left/.test(pb.text ?? ''), `its valuetext says percent, megabytes and time left ("${pb.text}")`);
  check(pb.label === 'Downloading the voice', 'the bar is labelled by the visible label');
  check(/42%/.test(await text('.prg-figure')) && /92 of 219 MB/.test(await text('.prg-detail')) && /^about 40 seconds left$/.test(await text('.prg-eta')), 'the box shows the real percent, the megabytes and the time left in words');
  await shot('voice-progress-42');
  await vp('installing-unknown', 840);
  check(await run(`document.querySelector('.prg-bar').getAttribute('role') === 'progressbar' && !document.querySelector('.prg-bar').hasAttribute('aria-valuenow')`), 'a task with no percent has no aria-valuenow (the correct indeterminate form)');
  check(/^12 seconds elapsed$/.test(await text('.prg-figure')) && !(await exists('.prg-eta')), 'and shows the elapsed time, named as elapsed, with no time-left slot');
  await vp('installing-estimate', 840);
  check(/About 40%/.test(await text('.prg-figure')) && (await exists('.prg-bar.prg-est')), 'a guess reads "About 40%" and the bar is striped, so it is not told by colour alone');
  check(!(await exists('.prg-eta')) && !/Working out/.test(await text('.prg')), 'a task with no real estimate has no time-left slot and no placeholder');
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  await vp('verifying', 840);
  check(await run(`(() => { const b = document.querySelector('.prg-bar'); return b.classList.contains('prg-unk') && !b.hasAttribute('aria-valuenow') && b.querySelector('.prg-fill').getAnimations().length >= 1; })()`), 'the final check is a truly indeterminate bar (no value, a moving segment), not a fake 30 percent');
  await vp('download-offline-error', 840);
  check(!(await exists('.prg-figure')) && (await text('.prg-label')) === "Couldn't download the voice", 'a failed download is titled as failed and shows no percentage');
  // the live region: only 25, 50, 75, 100 over a run of 1% steps
  await vp('downloading-0', 840);
  await run(`(() => { window.__said = []; const el = document.querySelector('.prg-sr'); new MutationObserver(() => { const t = el.textContent; if (t && window.__said[window.__said.length - 1] !== t) window.__said.push(t); }).observe(el, { childList: true, characterData: true, subtree: true }); })()`);
  await run(`(async () => { for (let p = 1; p <= 100; p++) { window.__vp.setPercent(p); await new Promise((r) => setTimeout(r, 30)); } })()`);
  await sleep(500);
  const said = await run(`window.__said`);
  check(said.length === 4 && /25 percent/.test(said[0]) && /50 percent/.test(said[1]) && /75 percent/.test(said[2]) && /100 percent/.test(said[3]), `1% steps from 0 to 100 are announced exactly 4 times, at 25, 50, 75 and 100 (${JSON.stringify(said)})`);
  check((await run(`document.querySelector('.prg-bar').getAttribute('aria-valuenow')`)) === '100', 'while the bar itself followed every step');
  check(await run(`document.querySelector('.prg-sr').getAttribute('role') === 'status' && document.querySelector('.prg-sr').getAttribute('aria-live') === 'polite'`), 'the announcements go to a polite status region');
  // an error is an alert
  await vp('install-error', 840);
  check(await run(`document.querySelector('.prg-message.error')?.getAttribute('role') === 'alert'`), 'a failed task is announced as an alert');

  }
  // ---- 6. Cancel: 44 px, focusable, sends the cancel, then Cancelled with Resume ----
  if (on('6')) {
  await vp('downloading-42', 840);
  const cb = await run(`(() => { const b = document.querySelector('.prg-cancel'); const r = b.getBoundingClientRect(); b.focus(); return { w: r.width, h: r.height, focused: document.activeElement === b, dis: b.disabled }; })()`);
  check(cb.w >= 44 && cb.h >= 44 && cb.focused && !cb.dis, `Cancel is at least 44 px, focusable and enabled (${Math.round(cb.w)}x${Math.round(cb.h)})`);
  check((await verdict('.prg-cancel')) === 'ok', 'Cancel is visible and not covered');
  await click('.prg-cancel');
  await sleep(500);
  check((await sent()).some((m) => m.call === 'cancel'), 'clicking Cancel sends the cancel');
  check(/Cancelled/.test(await text('.prg-message')) && (await exists('.prg-bar')), 'the box now says Cancelled');
  check(await run(`/^Resume \\(92 of 219 MB done\\)$/.test(document.querySelector('.prg-retry')?.textContent ?? '')`), 'with a Resume button that says how much is already done');
  check(!(await exists('.prg-cancel')), 'and Cancel is gone');
  await shot('voice-cancelled');
  await click('.prg-retry');
  await sleep(500);
  check((await sent()).some((m) => m.call === 'download') && (await exists('.prg-cancel')), 'Resume starts the download again, with Cancel back');

  }
  // ---- 7. voice chips: 12, none unlicensed, 44 px play buttons, one sample at a time ----
  if (on('7')) {
  await vp('ready-chosen', 840);
  const names = await run(`[...document.querySelectorAll('.vp-voice-name')].map((n) => n.textContent.trim().toLowerCase())`);
  check(names.length === 12, `there are 12 voice chips (${names.length})`);
  check(!names.some((n) => ['cosette', 'jean', 'giovanni', 'lola', 'juergen', 'rafael', 'alba'].includes(n)), 'none of the voices that are not cleared for use is offered');
  const plays = await run(`[...document.querySelectorAll('.vp-voice-play')].map((b) => { const r = b.getBoundingClientRect(); return { w: r.width, h: r.height, label: b.getAttribute('aria-label') }; })`);
  check(plays.length === 12 && plays.every((p) => p.w >= 44 && p.h >= 44 && /^Play sample of \w+/.test(p.label ?? '')), 'every play button is at least 44 px and named ("Play sample of Anna")');
  check(await run(`document.querySelector('.vp-voices').getAttribute('role') === 'radiogroup' && [...document.querySelectorAll('.vp-voice-pick')].filter((b) => b.getAttribute('aria-checked') === 'true').length === 1`), 'the chips are a radio group with exactly one selected');
  await run(`document.querySelector('.vp-voice-play[aria-label="Play sample of Anna"]').click()`);
  await sleep(250);
  check(await run(`document.querySelectorAll('.vp-voice-play[aria-pressed=true]').length === 1 && document.querySelector('.vp-voice-play[aria-label="Play sample of Anna"]').getAttribute('aria-pressed') === 'true'`), 'clicking play on Anna marks only Anna as playing');
  check((await sent()).some((m) => m.type === 'tts_sample' && m.action === 'play' && m.voice === 'anna'), 'and asks the sidecar to play that voice');
  await run(`document.querySelector('.vp-voice-play[aria-label="Play sample of George"]').click()`);
  await sleep(250);
  check(await run(`document.querySelectorAll('.vp-voice-play[aria-pressed=true]').length === 1 && document.querySelector('.vp-voice-play[aria-label="Play sample of George"]').getAttribute('aria-pressed') === 'true'`), 'clicking another voice stops the first: only George is playing');
  const msgs = await sent();
  check(msgs.some((m) => m.type === 'tts_sample' && m.action === 'stop' && m.voice === 'anna') && msgs.some((m) => m.action === 'play' && m.voice === 'george'), 'the first one was told to stop and the second to play');
  await run(`document.querySelector('.vp-voice-play[aria-label="Play sample of George"]').click()`);
  await sleep(250);
  check(await run(`document.querySelectorAll('.vp-voice-play[aria-pressed=true]').length === 0`), 'pressing the same voice again stops it');
  // picking a voice without playing it; arrows only move focus (roving tabindex)
  await run(`document.querySelector('.vp-voice-pick[aria-checked=true]').focus()`);
  await key('ArrowRight', 'ArrowRight', 39);
  await sleep(100);
  check(await run(`document.activeElement.classList.contains('vp-voice-pick') && document.activeElement.getAttribute('aria-checked') === 'false'`), 'ArrowRight moves focus to the next chip without selecting it');
  await run(`document.activeElement.click()`);
  await sleep(150);
  check(await run(`document.querySelectorAll('.vp-voice-pick[aria-checked=true]').length === 1 && document.activeElement.getAttribute('aria-checked') === 'true'`), 'Enter or click selects it, still exactly one selected');
  await vp('ready-chosen', 840);
  const idleH = await run(`Math.round(document.querySelector('.vp-step.now').getBoundingClientRect().height)`);
  await vp('voice-preparing-sample', 840);
  const prepH = await run(`Math.round(document.querySelector('.vp-step.now').getBoundingClientRect().height)`);
  check(/Preparing…/.test(await text('.vp-voice.preparing')) && !(await exists('.vp-step.now .prg')), 'a voice that is getting ready says "Preparing…" on its own chip, with no box added');
  check(Math.abs(idleH - prepH) <= 1, `and nothing below it moves while it prepares (step height ${idleH} then ${prepH})`);
  await vp('voice-playing', 840);
  check(/Playing…/.test(await text('.vp-voice.playing .vp-voice-state')) && (await exists('.vp-voice.playing .vp-eq')), 'the chip that is playing says "Playing…" and shows moving bars');
  await vp('ready-chosen', 840);
  check(/Tap a name to pick it, ▷ to hear it/.test(await text('.vp-hint')) && parseFloat(await run(`getComputedStyle(document.querySelector('.vp-hint')).fontSize`)) >= 13, 'the step says how to pick a voice and how to hear one');
  const playBtn = await run(`(() => { const b = document.querySelector('.vp-voice-play'); const r = b.getBoundingClientRect(); const bg = getComputedStyle(b).backgroundColor; return { w: r.width, h: r.height, icon: b.querySelector('svg').getBoundingClientRect().width, bg }; })()`);
  check(playBtn.w >= 44 && playBtn.h >= 44 && playBtn.icon >= 18 && playBtn.bg !== 'rgba(0, 0, 0, 0)', `the play button is a visible button with an 18 px icon (${JSON.stringify(playBtn)})`);
  await vp('ready-pick-voice', 840);
  check(/^Pick a voice to use Pocket\./.test(await text('.vp-hint')), 'with no voice chosen, the step says "Pick a voice" (that is why there is no main button yet)');
  await vp('ready-chosen', 390);
  check(await run(`(() => { const t = document.querySelector('.vp-voice.on .vp-voice-state-text'); const r = t.getBoundingClientRect(); return getComputedStyle(t).position !== 'absolute' && r.width > 30 && !!document.querySelector('.vp-voice.on svg') && document.querySelector('.vp-voice.on .vp-voice-pick').getAttribute('aria-checked') === 'true' && r.right <= document.querySelector('.vp-voice.on .vp-voice-play').getBoundingClientRect().left + 1; })()`), '[390] a chosen voice shows the word "Selected" with its check mark (name on one line, state on the next), not a small check alone');
  await vp('voice-playing', 840);
  const dist = await run(`(() => { const on = document.querySelector('.vp-voice.on'), pl = document.querySelector('.vp-voice.playing'); const c = (e) => getComputedStyle(e); return { onBg: c(on).backgroundColor, plBg: c(pl).backgroundColor, onBorder: c(on).borderTopColor, plBorder: c(pl).borderTopColor, onCheck: !!on.querySelector('svg.icon') && !on.querySelector('.vp-eq'), plBars: !!pl.querySelector('.vp-eq'), plLabel: pl.querySelector('.vp-voice-state').textContent }; })()`);
  check(dist.onBg !== dist.plBg && dist.onBorder !== dist.plBorder && dist.plBorder !== 'rgb(37, 188, 232)' && dist.onCheck && dist.plBars && /Playing/.test(dist.plLabel), `a playing chip looks different from the selected one: selected is a fill with a check, playing has bars and a label and no cyan outline (${JSON.stringify(dist)})`);

  }
  // ---- 8. memory warning and the one Recommended chip ----
  if (on('8')) {
  await vp('choose-model-low-ram', 840);
  const rec = await run(`(() => { const r = document.querySelector('.vp-model .vp-chip-info')?.closest('.vp-model')?.querySelector('.vp-model-name')?.textContent; const picked = document.querySelector('.vp-model[aria-checked=true] .vp-model-name')?.textContent; return { n: document.querySelectorAll('.vp-model .vp-chip-info').length, r, picked, button: document.querySelector('.vp-actions .primary')?.textContent, warn: (document.querySelector('.vp-warn')?.textContent ?? '').replace(/ /g, ' ') }; })()`);
  check(rec.n === 1 && rec.r === 'Small' && rec.picked === 'Small' && /Small, 47 MB/.test(rec.button) && /free memory/.test(rec.warn) && /Small is the lightest voice \(about 0\.5 GB/.test(rec.warn), `low memory: the badge, the pre-selection, the button and the warning all say Small (${JSON.stringify(rec)})`);
  check(!/Standard/.test(rec.warn + rec.button), 'low memory: Standard is never pre-selected or named in the button');
  const metaPx = await run(`[...document.querySelectorAll('.vp-model-facts, .vp-model-note')].map((e) => parseFloat(getComputedStyle(e).fontSize))`);
  check(metaPx.length === 6 && metaPx.every((n) => n >= 12.5), `the model details (size and memory) are at least 12.5 px (${metaPx.join(',')})`);
  check(/\d\u00a0MB/.test(await raw('.vp-model-facts')) && /\d\u00a0GB/.test(await raw('.vp-model-facts')), 'sizes keep their number and unit together (no-break space)');
  await vp('not-installed-low-ram', 840);
  const blurb = await text('.vp-card:nth-child(2) .vp-card-blurb');
  check(/Small voice model \(47 MB\)/.test(blurb) && /about 750 MB/.test(blurb) && !/1\.3 GB/.test(blurb), `the Pocket card's size claim follows the chosen model (${blurb})`);
  await vp('choose-model-roomy', 840);
  check(!(await exists('.vp-warn')), 'plenty of memory: no warning');
  check((await count('.vp-model .vp-radio')) === 3 && (await run(`document.querySelectorAll('.vp-model[aria-checked=true]').length === 1 && getComputedStyle(document.querySelector('.vp-model[aria-checked=true] .vp-radio')).backgroundImage.includes('gradient') && !getComputedStyle(document.querySelectorAll('.vp-model .vp-radio')[1]).backgroundImage.includes('gradient')`)), 'each model has a radio dot and only the chosen one is filled');
  check((await count('.vp-model .vp-chip-info')) === 1 && /Standard/.test(await run(`document.querySelector('.vp-model .vp-chip-info').closest('.vp-model').textContent`)), 'plenty of memory: exactly one Recommended and it is Standard');
  await run(`document.querySelectorAll('.vp-model')[1].focus()`);
  await key('ArrowDown', 'ArrowDown', 40);
  await sleep(150);
  check(await run(`document.querySelectorAll('.vp-model')[2].getAttribute('aria-checked') === 'true' && document.querySelectorAll('.vp-model[aria-checked=true]').length === 1`), 'the model options are radios: arrows move and select');
  check(/Download \(Small, 47 MB\)/.test(await text('.vp-actions .primary')), 'the one primary button names the model and its size');

  }
  // ---- 9. the credit line: one, readable ----
  await vp('ready-chosen', 840);
  const credit = await run(`(() => { const t = document.querySelector('.vp-root').textContent; return { n: (t.match(/Kyutai/g) ?? []).length, size: parseFloat(getComputedStyle(document.querySelector('.vp-credit')).fontSize), text: document.querySelector('.vp-credit').textContent }; })()`);
  check(credit.n === 1 && /Pocket voice by Kyutai, licensed CC BY 4\.0/.test(credit.text) && /VCTK/.test(credit.text) && /CC0/.test(credit.text) && credit.size >= 12, `there is one credit line (Kyutai, VCTK, CC0), at least 12 px (${credit.n} mentions, ${credit.size}px)`);

  // ---- 10. reduced motion: nothing in the section or the box animates ----
  if (on('10')) {
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  await vp('installing-unknown', 840);
  const moving = await run(`document.querySelector('.prg-unk .prg-fill')?.getAnimations().length ?? -1`);
  check(moving >= 1, `(proof the check can see motion) with motion allowed, an unknown wait slides (${moving} animation)`);
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  const calm = [];
  for (const state of ['installing-unknown', 'installing-estimate', 'downloading-42', 'voice-playing', 'ready-chosen']) {
    await vp(state, 840);
    // running animations, and any element still told to animate or to ease a change (a rule can name an animation the browser then cannot run, so the computed style is checked too)
    const n = await run(`[...document.querySelectorAll('.vp-root, .vp-root *, .prg, .prg *')].reduce((a, e) => { const c = getComputedStyle(e); return a + e.getAnimations().length + (c.animationName !== 'none' ? 1 : 0) + (c.transitionDuration.split(',').some((d) => parseFloat(d) > 0.001) ? 1 : 0); }, 0)`);
    if (n) calm.push(`${state}: ${n}`);
  }
  check(calm.length === 0, `with reduced motion nothing in .vp- or .prg- runs an animation or transition${calm.length ? ' -> ' + calm.join('; ') : ''}`);
  await vp('installing-unknown', 840);
  check(await run(`(() => { const f = document.querySelector('.prg-unk .prg-fill'); const r = f.getBoundingClientRect(), b = f.parentElement.getBoundingClientRect(); return r.width >= b.width - 2; })()`), 'and the unknown bar is a still, full, striped bar (the elapsed counter carries the news)');
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });

  }
  // ---- 11. contrast on the real surfaces, state by state ----
  if (on('11')) {
  const bads = [];
  const probe = async (state, sels) => { await vp(state, 840); for (const s of sels) { const c = await contrast(s); if (c !== -1 && c < 4.5) bads.push(`${state} ${s} ${c}`); } };
  await probe('downloading-42', ['.prg-label', '.prg-figure', '.prg-detail', '.prg-eta', '.vp-step-title', '.vp-step-state', '.vp-step-summary', '.vp-chip', '.vp-card-title', '.vp-card-blurb', '.vp-summary', '.vp-credit', '.vp-quiet']);
  await probe('install-error', ['.prg-message span', '.prg-retry', '.vp-step-title']);
  await probe('download-cancelled-resume', ['.prg-message span', '.prg-retry']);
  await probe('choose-model-low-ram', ['.vp-warn span', '.vp-model-name', '.vp-model-note', '.vp-model-facts', '.vp-chip', '.vp-actions .primary']);
  await probe('fallback-notice', ['.vp-notice-text span', '.vp-details-toggle', '.vp-notice .primary', '.vp-notice .ghost', '.vp-chip-warn']);
  await probe('ready-chosen', ['.vp-voice-name', '.vp-voice-state', '.vp-voice-play', '.vp-hint', '.vp-step-summary', '.vp-actions .primary', '.vp-actions .ghost', '.vp-remove']);
  await probe('voice-playing', ['.vp-voice.playing .vp-voice-state', '.vp-voice.on .vp-voice-name', '.vp-voice.on .vp-voice-state']);
  await probe('choose-model-roomy', ['.vp-model-facts', '.vp-model-note']);
  await probe('cannot-install', ['.vp-cmd code', '.vp-copy', '.vp-text']);
  await probe('install-error', ['.vp-cmd code', '.vp-copy.primary']);
  await probe('active', ['.vp-step-summary', '.vp-chip', '.vp-actions .ghost']);
  await probe('removed-freed', ['.vp-notice-text span', '.vp-text', '.vp-notice .primary']);
  await probe('remove-confirm', ['.vp-confirm p', '.vp-confirm .ghost', '.vp-danger']);
  check(bads.length === 0, `text contrast is at least 4.5:1 on its real background in every state checked${bads.length ? ' -> ' + bads.join('; ') : ''}`);

  }
  // ---- 12. phone and desktop layout ----
  if (on('12')) {
  await vp('ready-chosen', 390);
  check(await run(`(() => { const c = [...document.querySelectorAll('.vp-card')].map((e) => e.getBoundingClientRect()); return c.length === 2 && c[1].top >= c[0].bottom - 1; })()`), '[390] the engine cards stack');
  check((await run(`new Set([...document.querySelectorAll('.vp-voice')].map((e) => Math.round(e.getBoundingClientRect().left))).size`)) === 2, '[390] the voice chips are two columns');
  await vp('ready-chosen', 840);
  check(await run(`(() => { const c = [...document.querySelectorAll('.vp-card')].map((e) => e.getBoundingClientRect()); return c.length === 2 && Math.abs(c[1].top - c[0].top) < 2; })()`), '[840] the engine cards sit side by side');
  check((await run(`new Set([...document.querySelectorAll('.vp-voice')].map((e) => Math.round(e.getBoundingClientRect().left))).size`)) === 3, '[840] the voice chips are three columns');
  for (const state of ['not-installed', 'installing-estimate', 'install-error', 'choose-model-low-ram', 'downloading-42', 'download-cancelled-resume', 'voice-preparing-sample', 'ready-chosen', 'fallback-notice', 'remove-confirm']) {
    await vp(state, 390);
    const wide = await run(`(() => { const p = document.querySelector('.voice-panel').getBoundingClientRect(); const r = document.querySelector('.vp-root').getBoundingClientRect(); const out = [...document.querySelectorAll('.vp-root, .vp-root *')].filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && (b.right > r.right + 1 || b.left < r.left - 1) && getComputedStyle(e).position !== 'absolute'; }).map((e) => e.className || e.tagName); const box = document.querySelector('.prg'); const bb = box?.getBoundingClientRect(); return { out: out.slice(0, 4), rootOk: r.right <= p.right + 1 && r.left >= p.left - 1, boxOk: !bb || (bb.right <= r.right + 1 && bb.left >= r.left - 1) }; })()`);
    check(wide.out.length === 0 && wide.rootOk && wide.boxOk && (await noSide()), `[390] ${state}: nothing is wider than the panel and the progress box fits${wide.out.length ? ' -> ' + wide.out.join(',') : ''}`);
    if (['installing-estimate', 'download-cancelled-resume', 'fallback-notice', 'remove-confirm'].includes(state)) await shot(`voice-${state}-390`);
  }

  }
  // the remove row and the small buttons are big enough to hit, on a phone as well
  if (on('12')) for (const w of [390, 840]) {
    await vp('ready-chosen', w);
    check((await run(`Math.round(document.querySelector('.vp-remove').getBoundingClientRect().height)`)) >= 44, `[${w}] "Remove Pocket" has a hit area of at least 44 px`);
    check(await run(`document.querySelector('.vp-remove').getBoundingClientRect().top - document.querySelector('.vp-credit').getBoundingClientRect().bottom >= 8`), `[${w}] Remove Pocket keeps clear of the licence line`);
    await vp('fallback-notice', w);
    check((await run(`Math.round(document.querySelector('.vp-details-toggle').getBoundingClientRect().height)`)) >= 44, `[${w}] "Details" has a hit area of at least 44 px`);
    await vp('remove-confirm', w);
    const conf = await run(`(() => { const c = document.querySelector('.vp-confirm').getBoundingClientRect(); const cr = document.querySelector('.vp-credit').getBoundingClientRect(); const rm = document.querySelector('.vp-danger').getBoundingClientRect(); const keep = document.querySelector('.vp-confirm .ghost').getBoundingClientRect(); return { below: c.top >= cr.bottom - 1, h: rm.height, keepSide: Math.abs(keep.top - rm.top) < 3 || keep.top >= rm.bottom - 1, bg: getComputedStyle(document.querySelector('.vp-danger')).borderTopColor, usePocket: [...document.querySelectorAll('.vp-root button')].some((b) => /Use Pocket voice/.test(b.textContent)) }; })()`);
    check(conf.below && conf.h >= 40 && conf.keepSide && !conf.usePocket, `[${w}] confirming a removal is its own row below the credit, with a real danger button (${Math.round(conf.h)} px), Keep beside it, and no Use Pocket voice (${JSON.stringify(conf)})`);
  }

  // ---- 13. keyboard: cards, then the open step, then the footer; no trap, and Shift+Tab walks back ----
  if (on('13')) {
  await vp('choose-model-roomy', 840);
  await run(`document.querySelector('.vp-cards [role=radio][aria-checked=true]').focus()`);
  const where = () => run(`(() => { const a = document.activeElement; if (!a || a === document.body) return 'none'; const region = a.closest('.vp-cards') ? 'cards' : a.closest('.vp-steps') ? 'steps' : a.closest('.vp-foot') ? 'foot' : a.closest('.vp-root') ? 'root' : 'outside'; return region + ':' + (a.getAttribute('aria-label') || a.textContent.trim().slice(0, 18)); })()`);
  const forward = [await where()];
  for (let i = 0; i < 8; i++) { await key('Tab', 'Tab', 9); await sleep(60); forward.push(await where()); if (forward[forward.length - 1].startsWith('outside')) break; }
  const regions = forward.map((f) => f.split(':')[0]);
  const rank = { cards: 0, steps: 1, root: 1, foot: 2, outside: 3, none: 9 };
  check(regions.every((r, i) => i === 0 || rank[r] >= rank[regions[i - 1]]) && regions[0] === 'cards' && regions.includes('steps') && regions.includes('foot') && regions[regions.length - 1] === 'outside', `Tab goes cards, then the open step, then the footer, then leaves the section (${forward.join(' > ')})`);
  check(new Set(forward).size === forward.length, 'and never visits a control twice (no trap)');
  const back = [];
  for (let i = 0; i < forward.length - 1; i++) { await key('Tab', 'Tab', 9, 8); await sleep(60); back.push(await where()); }
  check(back[back.length - 1] === forward[0] || back.includes(forward[0]), `Shift+Tab walks back to the cards (${back.join(' < ')})`);

  }
  // ---- the buttons do what they say ----
  // ---- 14. flat rows, the finished stepper, and plain wording ----
  if (on('14')) {
    await vp('ready-chosen', 840);
    const flat = await run(`(() => { const st = [...document.querySelectorAll('.vp-step.done')].map((e) => { const c = getComputedStyle(e); return [c.borderLeftWidth, c.borderRightWidth, c.borderBottomWidth, c.backgroundColor, c.borderTopWidth].join('/'); }); return st; })()`);
    check(flat.length === 2 && flat.every((x) => x.startsWith('0px/0px/0px/rgba(0, 0, 0, 0)/1px')), `done steps are flat rows on a divider, with no box of their own (${flat.join(' | ')})`);
    check((await count('.vp-step.done .vp-step-summary')) === 1 && /Standard model, 219 MB/.test(await text('.vp-step.done .vp-step-summary')), 'a done step does not repeat "installed": only the model step carries a line');
    await vp('not-installed', 840);
    check((await run(`[...document.querySelectorAll('.vp-step.next .vp-step-state')].map((e) => e.textContent).join()`)) === 'Next,Later', 'the locked steps read "Next" and then "Later"');
    check(await run(`[...document.querySelectorAll('.vp-step.next')].every((e) => getComputedStyle(e).borderLeftWidth === '0px')`), 'locked steps have no box either');
    await vp('choose-model-roomy', 840);
    const mflat = await run(`[...document.querySelectorAll('.vp-model')].map((e) => [e.getAttribute('aria-checked'), getComputedStyle(e).borderLeftColor, getComputedStyle(e).backgroundColor])`);
    check(mflat.filter((m) => m[0] === 'false').every((m) => m[1] === 'rgba(0, 0, 0, 0)' && m[2] === 'rgba(0, 0, 0, 0)') && mflat.filter((m) => m[0] === 'true').every((m) => m[1] !== 'rgba(0, 0, 0, 0)'), 'unselected models have no box; the chosen one has a ring');
    await vp('removed-freed', 840);
    check(!(await exists('.vp-piper')), 'after a removal the Piper sentence that repeated the badge is gone');
    await vp('fallback-notice', 840);
    check((await text('.vp-card:nth-child(2) .vp-chip')) === 'Needs attention', 'after a fallback the Pocket card says "Needs attention", not "Ready"');
    const det = await run(`(() => { const c = getComputedStyle(document.querySelector('.vp-details-toggle')); return [c.fontWeight, c.textDecorationLine]; })()`);
    check(parseInt(det[0], 10) <= 400 && det[1] === 'none', `"Details" is quiet text, not bold or underlined (${det.join(' ')})`);
    await vp('voice-playing', 840);
    check(await run(`parseFloat(getComputedStyle(document.querySelector('.voice-teach-title')).fontSize) === parseFloat(getComputedStyle(document.querySelector('.vp-title')).fontSize)`), 'the older "Teach JARVIS your voice" heading is the same size as "Speaking voice"');
    await vp('active', 840);
    check(await run(`(() => { const a = document.querySelector('.vp-actions'); const edit = [...a.children].filter((c) => c.tagName === 'BUTTON').map((b) => b.getBoundingClientRect().right); const end = a.querySelector('.vp-actions-end button').getBoundingClientRect(); return end.left - Math.max(...edit) > 40 && /Use Piper again/.test(end ? a.querySelector('.vp-actions-end').textContent : ''); })()`), '"Use Piper again" (changing the engine) sits apart from Change voice and Change model (editing it)');
    // the finished stepper
    await vp('active', 840);
    const fin = await run(`(() => ({ now: document.querySelectorAll('.vp-step.now').length, done: document.querySelectorAll('.vp-step.done').length, s3: document.querySelectorAll('.vp-step')[2].textContent, chips: document.querySelectorAll('.vp-voice').length, btns: [...document.querySelectorAll('.vp-actions button')].map((b) => b.textContent) }))()`);
    check(fin.now === 0 && fin.done === 3 && /Pocket, Eve/.test(fin.s3) && /Done/.test(fin.s3) && fin.chips === 0, `when Pocket is live the three steps are Done, step 3 reads "Pocket, Eve", and no voice chips or "Now" are left (${JSON.stringify(fin)})`);
    check(fin.btns.join('|') === 'Change voice|Change model|Use Piper again', `the actions are ${fin.btns.join(', ')}`);
    await clickText('.vp-actions button', 'Change voice');
    await sleep(250);
    check((await count('.vp-voice')) === 12 && (await count('.vp-step.now')) === 1 && (await exists('.vp-actions .ghost')), '"Change voice" unfolds the 12 chips with a way back');
    await run(`document.querySelector('.vp-voice-pick:not([aria-checked=true])').click()`);
    await sleep(250);
    check((await sent()).some((m) => m.type === 'set_tts' && m.engine === 'pocket' && m.voice && m.voice !== 'eve'), 'picking another voice while Pocket is live sends it at once');
    await clickText('.vp-actions button', 'Done');
    await sleep(200);
    check((await count('.vp-voice')) === 0, 'Done folds them away again');
  }

  if (on('buttons')) {
  await vp('not-installed', 840);
  await clickText('.vp-actions button', 'Install add-on');
  await sleep(500);
  check((await sent()).some((m) => m.call === 'install') && /Installing the add-on/.test(await text('.prg-label')) && (await exists('.prg-cancel')), 'Install add-on asks the sidecar to install and shows the progress box with Cancel');
  check(!(await exists('.vp-actions .primary')), 'and the primary button is gone while it runs');
  await vp('choose-model-roomy', 840);
  await clickText('.vp-actions button', 'Download');
  await sleep(500);
  check((await sent()).some((m) => m.call === 'download' && m.model === 'english' && m.voice === 'eve'), 'Download sends the chosen model and the voice');
  await vp('ready-chosen', 840);
  await clickText('.vp-actions button', 'Use Pocket voice');
  await sleep(400);
  const useMsg = (await sent()).find((m) => m.type === 'set_tts');
  check(useMsg && useMsg.engine === 'pocket' && useMsg.model === 'english' && useMsg.voice === 'eve', `Use Pocket voice sends set_tts with the model and voice (${JSON.stringify(useMsg)})`);
  const after = await run(`(() => { const t = document.querySelector('.vp-root').textContent; return { sw: (t.match(/Switching to Pocket/g) ?? []).length, nxt: (t.match(/next reply/gi) ?? []).length, now: document.querySelectorAll('.vp-step.now').length, prim: document.querySelectorAll('.vp-root button.primary').length, s3: document.querySelectorAll('.vp-step')[2].textContent }; })()`);
  check(after.sw === 1 && after.nxt <= 1 && after.now === 0 && after.prim === 0 && /Pocket, Eve/.test(after.s3), `after it, "Switching to Pocket" is said once, the steps are done, and no primary button is left (${JSON.stringify(after)})`);
  await shot('voice-after-use');
  await vp('fallback-notice', 840);
  check(/Piper for now/.test(await text('.vp-notice')) && (await run(`[...document.querySelectorAll('.vp-notice button')].map((b) => b.textContent).filter((t) => t !== 'Details').join('|')`)) === 'Try Pocket again|Keep Piper', 'a fallback shows one status line with Try Pocket again and Keep Piper');
  await click('.vp-details-toggle');
  await sleep(100);
  check(/out of memory/.test(await text('.vp-details')), 'Details shows the reason');
  await clickText('.vp-notice button', 'Keep Piper');
  await sleep(300);
  check((await sent()).some((m) => m.type === 'set_tts' && m.engine === 'piper') && !(await exists('.vp-notice')), 'Keep Piper sends set_tts piper and the notice goes away');
  await vp('remove-confirm', 840);
  check(!(await exists('[role=dialog]')) && /Remove Pocket\?/.test(await text('.vp-confirm')), 'removing asks inline, not in a dialog');
  await clickText('.vp-confirm button', 'Remove');
  await sleep(500);
  check((await sent()).some((m) => m.call === 'remove') && /Pocket removed\. Freed 1\.3 GB/.test(await text('.vp-notice')) && (await text('.vp-notice button')) === 'Set up Pocket', 'confirming removes it and says what was freed');
  await vp('downloading-42', 840);
  check(!(await exists('.vp-remove')) && !/Finish or cancel/.test(await text('.vp-foot')), 'while a task runs there is no Remove Pocket at all (nothing disabled and left on screen)');
  await vp('removed-freed', 840);
  await clickText('.vp-notice button', 'Set up Pocket');
  await sleep(300);
  check((await exists('.vp-steps')) && /Install add-on/.test(await text('.vp-actions .primary')) , 'after a removal, "Set up Pocket" opens the install step: there is no dead end');
  await vp('s0-current', 840);
  check(!(await exists('.vp-root')) && (await exists('.voice-panel')), 'a sidecar without the Pocket endpoints shows the Voice panel as before, with no new section');
  await vp('s0-current', 390);
  check(await noSide(), '[390] and that panel does not scroll sideways');
  await shot('voice-s0-390');
  }
}
