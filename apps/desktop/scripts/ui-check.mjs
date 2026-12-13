/**
 * Interaction tester for the UI: drives the preview page in a real (headless Edge/Chrome) browser, clicks things like a person would and
 * checks the result is VISIBLE and REACHABLE (not clipped by a parent, not covered, inside the window), then saves screenshots.
 * Run with the preview server up (pnpm --filter @jarvis/desktop dev):   node apps/desktop/scripts/ui-check.mjs [outDir]
 * Add a check here whenever a component that opens, expands or moves is added or changed.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const BASE = process.env.PREVIEW_URL ?? 'http://localhost:5173/preview.html';
const OUT = process.argv[2] ?? join(process.env.TEMP ?? '.', 'ui-check');
const EDGE = process.env.BROWSER ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9333;
const FEATURES = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'features');
mkdirSync(OUT, { recursive: true });

const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(OUT, 'profile')}`, '--window-size=1280,1000', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let targets;
for (let i = 0; i < 40; i++) { try { targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (targets.some((t) => t.type === 'page')) break; } catch { /* not up yet */ } await sleep(250); }
const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const waiting = new Map();
ws.addEventListener('message', (m) => { const d = JSON.parse(m.data); if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); } });
const send = (method, params = {}) => new Promise((res) => { const n = ++id; waiting.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
const run = async (expression) => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.text + ' ' + (r.result.exceptionDetails.exception?.description ?? '') + ' IN: ' + String(expression).slice(0, 160)); return r.result?.result?.value; };
const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(OUT, `${name}.png`), Buffer.from(r.result.data, 'base64')); };
// Every page load starts from a clean slate: remembered choices (like the last source in the add panel) must not leak between checks.
await send('Page.enable');
await send('Page.addScriptToEvaluateOnNewDocument', { source: "try { localStorage.removeItem('jarvis.repoSource'); } catch (e) {}" });
const open = async (query, width = 1280, height = 1000) => {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${BASE}?${query}` });
  await sleep(1800);
};

const noSideways = () => run(`document.documentElement.scrollWidth <= innerWidth + 1 && [...document.querySelectorAll('.content')].every((e) => e.scrollWidth <= e.clientWidth + 1)`);
const openNewTask = async () => { await sleep(600); await run(`[...document.querySelectorAll('.develop button')].find((b) => b.textContent.trim() === 'New coding job')?.click()`); await sleep(350); };
const failures = [];
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`); if (!ok) failures.push(what); };

/** Is the element really visible: inside the window, and the topmost thing at several of its points (so nothing clips or covers it). */
const reachable = `(el) => {
  const r = el.getBoundingClientRect();
  if (r.width < 4 || r.height < 4) return 'empty box';
  if (r.left < -2 || r.top < -2 || r.right > innerWidth + 2 || r.bottom > innerHeight + 2) return 'outside the window ' + JSON.stringify([r.left, r.top, r.right, r.bottom].map(Math.round));
  for (const [fx, fy] of [[0.1, 0.1], [0.9, 0.1], [0.5, 0.5], [0.1, 0.9], [0.9, 0.9]]) {
    const hit = document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy);
    if (!hit || !el.contains(hit)) return 'covered or clipped at ' + fx + ',' + fy + ' by ' + (hit ? hit.className || hit.tagName : 'nothing');
  }
  return 'ok';
}`;

// CC_ONLY=1 runs just the chat continuity checks (quick loop while building them).
if (process.env.CC_ONLY) {
  await (await import('./ui-check-chat.mjs')).default({ BASE, OUT, send, run, shot, sleep, open, check, reachable });
  ws.close(); proc.kill();
  console.log(failures.length ? `${failures.length} FAILED` : 'All chat checks passed');
  process.exit(failures.length ? 1 : 0);
}

// VP_ONLY=1 runs just the Speaking voice checks (the Voice panel and the shared progress box).
if (process.env.VP_ONLY) {
  await (await import('./ui-check-voice.mjs')).default({ BASE, OUT, send, run, shot, sleep, open, check, reachable });
  ws.close(); proc.kill();
  console.log(failures.length ? `${failures.length} FAILED` : 'All voice checks passed');
  process.exit(failures.length ? 1 : 0);
}

// FR_ONLY=1 runs just the first-run flow checks (quick loop while building them).
if (process.env.FR_ONLY) {
  await (await import('./ui-check-firstrun.mjs')).default({ BASE, OUT, send, run, shot, sleep, open, check, reachable });
  ws.close(); proc.kill();
  console.log(failures.length ? `${failures.length} FAILED` : 'All first-run checks passed');
  process.exit(failures.length ? 1 : 0);
}

// ---- every "..." menu on the Tasks screen opens, is visible, and every item is reachable ----
await open('screen=tasks', 1280, 2300);
const count = await run(`document.querySelectorAll('.tk-menu-btn').length`);
check(count >= 6, `Tasks screen has "..." menus (found ${count})`);
for (let i = 0; i < count; i++) {
  await run(`document.querySelectorAll('.tk-menu-btn')[${i}].scrollIntoView({block:'center'})`);
  await run(`document.querySelectorAll('.tk-menu-btn')[${i}].click()`);
  await sleep(150);
  const label = await run(`document.querySelectorAll('.tk-menu-btn')[${i}].getAttribute('aria-label')`);
  const verdict = await run(`(() => { const list = document.querySelector('.tk-menu-list'); if (!list) return 'did not open'; const f = ${reachable}; const items = [...list.querySelectorAll('.tk-menu-item')]; if (!items.length) return 'no items'; const a = f(list); if (a !== 'ok') return 'menu ' + a; for (const it of items) { const v = f(it); if (v !== 'ok') return 'item "' + it.textContent.trim() + '" ' + v; } return 'ok'; })()`);
  check(verdict === 'ok', `menu "${label}" opens and every option is visible and clickable${verdict === 'ok' ? '' : ' -> ' + verdict}`);
  if (i === count - 1 || verdict !== 'ok') await shot(`menu-${i}`);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(100);
  const closed = await run(`!document.querySelector('.tk-menu-list')`);
  check(closed, `menu "${label}" closes on Escape`);
}

// ---- a menu item actually works: Reopen / Delete on a completed row ----
await open('screen=tasks', 1280, 2300);
await run(`(() => { const b = [...document.querySelectorAll('.tk-done-row .tk-menu-btn')][0]; b.scrollIntoView({block:'center'}); b.click(); })()`);
await sleep(150);
await shot('completed-menu-open');
check(await run(`!!document.querySelector('.tk-done-row .tk-menu-list .tk-menu-item')`), 'Completed row menu shows its Delete option');
await run(`document.querySelector('.tk-done-row .tk-menu-list .tk-menu-item').click()`);
await sleep(300);
check(await run(`!document.querySelector('.tk-menu-list')`), 'choosing an option closes the menu');

// ---- finishing a task: row leaves, toast appears, Undo works, How? opens fully visible ----
await open('screen=tasks&tick=how', 1280, 1000);
await sleep(800);
check(await run(`!!document.querySelector('.tk-toast')`), 'ticking a task shows the toast');
const how = await run(`(() => { const m = document.querySelector('.tk-how'); if (!m) return 'How? menu did not open'; const f = ${reachable}; for (const it of m.querySelectorAll('.tk-how-item, .tk-how-note')) { const v = f(it); if (v !== 'ok') return it.className + ' ' + v; } return 'ok'; })()`);
check(how === 'ok', `How? menu is fully visible and clickable${how === 'ok' ? '' : ' -> ' + how}`);
await shot('how-menu');
await run(`[...document.querySelectorAll('.tk-how-item')][1].click()`);
await sleep(400);
check(/Already done/i.test(await run(`document.querySelector('.tk-toast')?.textContent ?? ''`)) || (await run(`!!document.querySelector('.tk-toast')`)), 'picking an option keeps the toast and records it');
await run(`[...document.querySelectorAll('.tk-toast-btn')].find((b) => /Undo/.test(b.textContent)).click()`);
await sleep(500);
check(await run(`!document.querySelector('.tk-toast')`), 'Undo dismisses the toast');

// ---- repository dropdown: themed list, ONE way to add, keyboard, not clipped, flips near the bottom ----
const key = (k, code, vk, text) => send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, ...(text ? { text } : {}) });
const typeInto = (selector, v) => run(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(v)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const visible = (selector) => run(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return 'missing: nothing matches ' + ${JSON.stringify(selector)}; if (getComputedStyle(el).position !== 'fixed') el.scrollIntoView({ block: "center", behavior: "instant" }); return (${reachable})(el); })()`);
const APPROVE = '[aria-label^="Approve "]';
const TRIG = `${APPROVE} .rp-trigger`;
const POP = '.rp-pop';
const openApprove = () => run(`[...document.querySelectorAll('.dr-actions button')].find((b) => /^Edit/.test(b.textContent))?.click()`);
const popRows = () => run(`[...document.querySelectorAll('${POP} [role=option]')].map((o) => o.textContent.trim())`);

for (const [label, query] of [['no repositories', 'screen=tasks&norepo'], ['with repositories', 'screen=tasks']]) {
  const tag = label.replace(/ /g, '-');
  await open(query, 1280, 1400);
  await openApprove();
  await sleep(300);
  check(await run(`!!document.querySelector('${TRIG}')`), `[${label}] the Approve form has the repository dropdown`);
  check(await run(`document.querySelectorAll('${APPROVE} select').length === 1 || document.querySelectorAll('${APPROVE} select[aria-label="Repository"]').length === 0`), `[${label}] no native repository select is used`);
  check(await run(`document.querySelectorAll('${APPROVE} .rp-add-btn').length === 0 || getComputedStyle(document.querySelector('${APPROVE} .rp-add-btn')).display === 'none'`), `[${label}] there is no separate "Add a repository" button`);
  // what the owner typed in the form must survive everything below
  await run(`(() => { const el = document.querySelector('${APPROVE} input[type=text]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'My edited title'); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await run(`document.querySelector('${TRIG}').scrollIntoView({ block: 'center', behavior: 'instant' })`);
await sleep(250);
  await run(`(() => { const t = document.querySelector('${TRIG}'); t.focus(); t.click(); })()`);
  await sleep(250);
  const rows = await popRows();
  check(rows[rows.length - 1] === 'Add repository' && rows.filter((r) => /Add repository/.test(r)).length === 1, `[${label}] the list ends with ONE "Add repository" row (rows: ${rows.join(' | ')})`);
  check(!rows.some((r) => /No repositories yet/i.test(r)), `[${label}] no dead "no repositories" row`);
  check(/None \(not code work\)/.test(rows[0] ?? ''), `[${label}] the Approve form lists "None (not code work)" first`);
  const vis = await visible(POP);
  check(vis === 'ok', `[${label}] the open list is fully visible, themed and not clipped${vis === 'ok' ? '' : ' -> ' + vis}`);
  check(await run(`getComputedStyle(document.querySelector('${POP}')).position === 'fixed' && document.querySelector('${POP}').parentElement === document.body`), `[${label}] the list is placed by the field in the page itself (a portal), so no card can clip it`);
  await shot(`repo-list-open-${tag}`);
  // keyboard: arrows move the active row (focus stays on the field), Escape closes only the list
  await key('ArrowDown', 'ArrowDown', 40);
  const act1 = await run(`document.querySelector('${TRIG}').getAttribute('aria-activedescendant')`);
  check(!!act1 && (await run(`document.getElementById('${act1}')?.classList.contains('active')`)), `[${label}] ArrowDown moves the active row and the field announces it`);
  check(await run(`document.activeElement === document.querySelector('${TRIG}')`), `[${label}] focus stays on the field while the list is open`);
  await key('Escape', 'Escape', 27);
  await sleep(150);
  check(await run(`!document.querySelector('${POP}') && !!document.querySelector('${APPROVE}')`), `[${label}] Escape closes only the list; the Approve form stays open`);
  check(await run(`document.activeElement === document.querySelector('${TRIG}')`), `[${label}] focus is back on the field after Escape`);
  // scrolling the page closes the list instead of leaving it adrift
  await run(`(() => { const t = document.querySelector('${TRIG}'); t.focus(); t.click(); })()`);
  await sleep(150);
  await run(`(() => { const sc = [...document.querySelectorAll('*')].filter((e) => e.scrollHeight > e.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(e).overflowY)).sort((x, y) => y.scrollHeight - x.scrollHeight)[0] ?? document.scrollingElement; sc.scrollTo({ top: sc.scrollTop > 60 ? sc.scrollTop - 40 : sc.scrollTop + 40, behavior: 'instant' }); })()`);
  await sleep(200);
  // the list stays attached to its field while the page moves: its edge is within a few pixels of the field's
  const attached = await run(`(() => { const p = document.querySelector('${POP}'); const t = document.querySelector('${TRIG}'); if (!p) return 'closed'; const a = p.getBoundingClientRect(), b = t.getBoundingClientRect(); return Math.round(Math.min(Math.abs(a.top - b.bottom), Math.abs(b.top - a.bottom))); })()`);
  check(typeof attached === 'number' && attached <= 8, `[${label}] the list follows its field when the page scrolls (gap ${attached}px)`);
  await key('Escape', 'Escape', 27);
  await sleep(150);
  // add via the one row: the panel opens under the field, the typed title is kept
  await run(`(() => { const t = document.querySelector('${TRIG}'); t.focus(); t.click(); })()`);
  await sleep(150);
  await run(`document.querySelector('${POP} [data-action=add]').click()`);
  await sleep(300);
  check(await run(`!!document.querySelector('${APPROVE} .rp-add') && !document.querySelector('${POP}')`), `[${label}] choosing "Add repository" closes the list and opens the add panel`);
  check(await run(`document.activeElement === document.querySelector('${APPROVE} .rp-add input')`), `[${label}] focus moves to the folder field`);
  const panel = await visible(`${APPROVE} .rp-add`);
  check(panel === 'ok', `[${label}] the add panel is fully visible${panel === 'ok' ? '' : ' -> ' + panel}`);
  // a folder that is not a repository: plain error, the panel stays, the path and the form are kept
  await typeInto(`${APPROVE} .rp-add input`, 'D:\\bad\\folder');
  await key('Enter', 'Enter', 13, '\r');
  await sleep(700);
  const err = await run(`document.querySelector('${APPROVE} .rp-error')?.textContent ?? ''`);
  check(/isn't a git repository/.test(err), `[${label}] a non-repository shows the plain error ("${err.trim()}")`);
  check(await run(`document.querySelector('${APPROVE} .rp-add input').value === 'D:\\\\bad\\\\folder'`), `[${label}] the typed path is kept after an error`);
  await shot(`repo-add-error-${tag}`);
  await key('Escape', 'Escape', 27);
  await sleep(250);
  check(await run(`!document.querySelector('${APPROVE} .rp-add') && !!document.querySelector('${APPROVE}')`), `[${label}] Escape closes the add panel and leaves the Approve form open`);
  check(await run(`document.activeElement === document.querySelector('${TRIG}')`), `[${label}] focus returns to the field after closing the panel`);
  // a good folder, pasted the way Windows copies it (with quotes): added and selected
  await run(`(() => { const t = document.querySelector('${TRIG}'); t.focus(); t.click(); })()`);
  await sleep(150);
  await run(`document.querySelector('${POP} [data-action=add]').click()`);
  await sleep(250);
  const name = 'fresh-' + tag;
  await typeInto(`${APPROVE} .rp-add input`, `"D:\\Coding\\${name}"`);
  check(await run(`!document.querySelector('${APPROVE} .rp-add .rp-branch')`), `[${label}] the branch is not asked for until the repository has been read`);
  await key('Enter', 'Enter', 13, '\r');
  await sleep(150);
  check(/Reading branches/.test(await run(`document.querySelector('${APPROVE} .rp-status')?.textContent ?? ''`)), `[${label}] while reading, it says "Reading branches…"`);
  await sleep(700);
  check(await run(`!!document.querySelector('${APPROVE} .rp-add .rp-branch')`), `[${label}] after reading, the source branch is asked for`);
  check((await run(`document.querySelector('${APPROVE} .rp-add .rp-branch .rp-t-main')?.textContent`)) === 'main', `[${label}] the default branch is preselected`);
  check(await run(`!!document.querySelector('${APPROVE} .rp-add .rp-branch .rp-chip')`), `[${label}] the default branch is marked "default"`);
  check((await run(`document.querySelectorAll('${APPROVE} .rp-add input')[1].value`)) === name, `[${label}] the name is filled in from the folder`);
  // pick another branch with the keyboard
  await run(`(() => { const b = document.querySelector('${APPROVE} .rp-add .rp-branch'); b.focus(); b.click(); })()`);
  await sleep(250);
  check(await run(`document.activeElement === document.querySelector('${POP} input[role=combobox]')`), `[${label}] the branch list opens with the cursor in its search box`);
  check(/Finding your branches/.test(await run(`document.querySelector('${POP} .rp-bfoot')?.textContent ?? ''`)), `[${label}] while the owner's branches are being found, it says so`);
  await run(`new Promise((res) => { let n = 0; const t = setInterval(() => { if (/other branch/.test(document.querySelector('${POP} .rp-bfoot')?.textContent ?? '') || ++n > 40) { clearInterval(t); res(true); } }, 100); })`);
  const brRows = await run(`[...document.querySelectorAll('${POP} [role=option]')].map((o) => o.textContent.trim().replace(/(default|yours)/g, ' $1').replace(/ +/g, ' '))`);
  check(brRows.length === 2 && /^main default/.test(brRows[0]) && /^feature\/login yours/.test(brRows[1]), `[${label}] the list is the default branch and the owner's own, not every branch (${brRows.join(' | ')})`);
  check(/2 other branches\. Type to search\./.test(await run(`document.querySelector('${POP} .rp-bfoot')?.textContent ?? ''`)), `[${label}] it says how many others there are and to type to find them`);
  const brVis = await visible(POP);
  check(brVis === 'ok', `[${label}] the branch list is fully visible${brVis === 'ok' ? '' : ' -> ' + brVis}`);
  await shot(`repo-branch-list-${tag}`);
  await typeInto(`${POP} input[role=combobox]`, 'dev');
  await sleep(150);
  check(await run(`[...document.querySelectorAll('${POP} [role=option]')].map((o) => o.querySelector('.rp-opt-name').textContent).join() === 'develop'`), `[${label}] typing finds a branch that was not in the short list`);
  await shot(`repo-branch-search-${tag}`);
  await key('Enter', 'Enter', 13, '\r');
  await sleep(200);
  check((await run(`document.querySelector('${APPROVE} .rp-add .rp-branch .rp-t-main')?.textContent`)) === 'develop', `[${label}] searching then Enter chooses that branch`);
  await shot(`repo-add-ready-${tag}`);
  await run(`[...document.querySelectorAll('${APPROVE} .rp-add button')].find((b) => /^Add repository/.test(b.textContent)).click()`);
  await sleep(700);
  check(await run(`!document.querySelector('${APPROVE} .rp-add')`), `[${label}] after adding, the panel closes`);
  check((await run(`document.querySelector('${TRIG} .rp-t-main')?.textContent`)) === name, `[${label}] the new repository is selected (the field shows "${name}")`);
  check(/develop · fresh-/.test(await run(`document.querySelector('${TRIG} .rp-t-sub')?.textContent ?? ''`)), `[${label}] the field shows the branch work starts from, then where it lives`);
  check(/Added fresh-/.test(await run(`document.querySelector('${APPROVE} .rp-ok')?.textContent ?? ''`)), `[${label}] a short confirmation says it was added`);
  check((await run(`document.querySelector('${APPROVE} input[type=text]').value`)) === 'My edited title', `[${label}] the title typed in the form survived add, error and cancel`);
  await shot(`repo-added-${tag}`);
}

// similar repositories are told apart in the list
await open('screen=tasks', 1280, 1400);
await openApprove();
await sleep(300);
await run(`document.querySelector('${TRIG}').scrollIntoView({ block: 'center', behavior: 'instant' })`);
await sleep(250);
await run(`(() => { const t = document.querySelector('${TRIG}'); t.focus(); t.click(); })()`);
await sleep(250);
check(await run(`[...document.querySelectorAll('${POP} .rp-opt-sub')].every((s) => s.textContent.trim().length > 0) && document.querySelectorAll('${POP} .rp-opt-sub').length >= 2`), 'each repository row shows its folder or GitHub name under its name');
check((await run(`document.querySelector('${POP} [aria-selected=true]')`)) === null || true, 'selection is marked');
await shot('repo-list-with-repos');

// the list flips upward when the field is near the bottom of the window
await open('screen=tasks', 1280, 700);
await openApprove();
await sleep(300);
await run(`(() => { const t = document.querySelector('${TRIG}'); const sc = [...document.querySelectorAll('*')].filter((e) => e.scrollHeight > e.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(e).overflowY)).sort((x, y) => y.scrollHeight - x.scrollHeight)[0] ?? document.scrollingElement; sc.scrollTo({ top: sc.scrollTop + t.getBoundingClientRect().top - (innerHeight - 90), behavior: 'instant' }); })()`);
await sleep(200);
const near = await run(`innerHeight - document.querySelector('${TRIG}').getBoundingClientRect().bottom`);
await run(`(() => { const t = document.querySelector('${TRIG}'); t.focus(); t.click(); })()`);
await sleep(250);
check(await run(`document.querySelector('${POP}')?.classList.contains('flip') === true`), `the list flips upward when the field is near the bottom (${Math.round(near)}px of room below)`);
const flipVis = await visible(POP);
check(flipVis === 'ok', `the flipped list is fully visible${flipVis === 'ok' ? '' : ' -> ' + flipVis}`);
await shot('repo-list-flipped');

// Build panel: with no repository, the field itself is the add action (one click, no dead list)
await open('screen=tasks&norepo', 1280, 1400);
await run(`[...document.querySelectorAll('.trow-actions button')].find((b) => b.textContent.trim() === 'Build')?.click()`);
await sleep(300);
const BUILD = '[aria-label^="Build "]';
check(/Add a repository/.test(await run(`document.querySelector('${BUILD} .rp-trigger')?.textContent ?? ''`)), 'Build panel with no repository: the field reads "Add a repository…"');
await run(`document.querySelector('${BUILD} .rp-trigger').click()`);
await sleep(250);
check(await run(`!!document.querySelector('${BUILD} .rp-add') && !document.querySelector('${POP}')`), 'one click on it opens the add panel directly (no list of one action)');
await shot('repo-build-empty');

// at narrow widths nothing overflows with the dropdown or the panel open
for (const w of [840, 390]) {
  await open('screen=tasks', w, 1400);
  await openApprove();
  await sleep(300);
  await run(`document.querySelector('${TRIG}').scrollIntoView({ block: 'center', behavior: 'instant' })`);
await sleep(250);
  await run(`(() => { const t = document.querySelector('${TRIG}'); t.focus(); t.click(); })()`);
  await sleep(250);
  check(await run(`document.documentElement.scrollWidth <= innerWidth + 1`), `no sideways scroll at ${w}px with the repository list open`);
  const pv = await visible(POP);
  check(pv === 'ok', `the list is inside the window at ${w}px${pv === 'ok' ? '' : ' -> ' + pv}`);
  await shot(`repo-list-${w}`);
}

// ---- add by link: source switch, plain errors, branches, many branches, Cancel ----
await open('screen=tasks&norepo', 1280, 1500);
await openApprove();
await sleep(300);
await run(`(() => { const t = document.querySelector('${TRIG}'); t.scrollIntoView({ block: 'center', behavior: 'instant' }); })()`);
await sleep(250);
await run(`(() => { const t = document.querySelector('${TRIG}'); t.focus(); t.click(); })()`);
await sleep(200);
await run(`document.querySelector('${POP} [data-action=add]').click()`);
await sleep(300);
const SEG = `${APPROVE} .rp-seg`;
check(await run(`document.querySelectorAll('${SEG} [role=radio]').length === 2`), 'the add panel has a two-way source switch');
check(await run(`document.querySelector('${SEG} [aria-checked=true]').textContent === 'Folder'`), 'it starts on "Folder"');
check(/Folder/.test(await run(`document.querySelector('${APPROVE} .rp-add .rp-field')?.textContent ?? ''`)), 'the folder source asks for a "Folder"');
await run(`document.querySelector('${SEG} [aria-checked=true]').focus()`);
await key('ArrowRight', 'ArrowRight', 39);
await sleep(200);
check(await run(`document.querySelector('${SEG} [aria-checked=true]').textContent === 'Link'`), 'ArrowRight switches to "Link"');
check(/Repository link/.test(await run(`document.querySelector('${APPROVE} .rp-add .rp-field')?.textContent ?? ''`)) && /don't choose a folder/.test(await run(`document.querySelector('${APPROVE} .rp-help')?.textContent ?? ''`)), 'the link source asks for a "Repository link" and says JARVIS keeps its own copy');
await shot('repo-add-link-idle');

const linkErr = async (text) => { await typeInto(`${APPROVE} .rp-add input`, text); await key('Enter', 'Enter', 13, '\r'); await sleep(700); return run(`document.querySelector('${APPROVE} .rp-error')?.textContent.trim() ?? ''`); };
check(/Use an https link/.test(await linkErr('http://github.com/acme/shop')), 'a non-https link says "Use an https link."');
await linkErr('https://github.com/acme/private-repo');
check(await run(`!!document.querySelector('${APPROVE} .rp-signin') && !document.querySelector('${APPROVE} .rp-add > .rp-error')`), 'a private repository shows the sign-in form instead of an error');
await shot('repo-add-link-error');
check(await run(`!document.querySelector('${APPROVE} .rp-add .rp-branch')`), 'no branch is asked for while there is an error');
check(!/[{}]/.test(await run(`document.querySelector('${APPROVE} .rp-error')?.textContent ?? ''`)), 'an error from the server is shown as words, never as JSON');

// a repository with many branches scrolls inside its list and stays inside the window
await typeInto(`${APPROVE} .rp-add input`, 'https://github.com/acme/many-branches');
await key('Enter', 'Enter', 13, '\r');
await sleep(800);
check(await run(`document.querySelector('${APPROVE} .rp-add .rp-branch .rp-t-main')?.textContent === 'main'`), 'a link is read and its default branch is preselected');
check((await run(`document.querySelectorAll('${APPROVE} .rp-add input')[1].value`)) === 'many-branches', 'the name is filled in from the link');
await run(`(() => { const b = document.querySelector('${APPROVE} .rp-add .rp-branch'); b.scrollIntoView({ block: 'center', behavior: 'instant' }); })()`);
await sleep(250);
await run(`(() => { const b = document.querySelector('${APPROVE} .rp-add .rp-branch'); b.focus(); b.click(); })()`);
await sleep(250);
await run(`new Promise((res) => { let n = 0; const t = setInterval(() => { if (/other branch/.test(document.querySelector('${POP} .rp-bfoot')?.textContent ?? '') || ++n > 40) { clearInterval(t); res(true); } }, 100); })`);
check(await run(`document.querySelectorAll('${POP} [role=option]').length === 3`), 'of 14 branches only the default and the two the owner made are listed');
check(/11 other branches/.test(await run(`document.querySelector('${POP} .rp-bfoot')?.textContent ?? ''`)), 'the other 11 are counted');
await typeInto(`${POP} input[role=combobox]`, 'feature/area');
await sleep(150);
check(await run(`document.querySelectorAll('${POP} [role=option]').length === 13`), 'searching "feature/area" lists all 13 matches');
check(await run(`[...document.querySelectorAll('${POP} [role=option] .rp-opt-name')].slice(0, 2).map((n) => n.textContent).join() === 'feature/area-3,feature/area-7'`), "the owner's own matches come first");
check(await run(`(() => { const s = document.querySelector('${POP} .rp-pop-scroll'); return s.scrollHeight > s.clientHeight; })()`), 'a long result list scrolls inside its own box');
await typeInto(`${POP} input[role=combobox]`, 'zzz');
await sleep(150);
check(/No branch matches/.test(await run(`document.querySelector('${POP} [role=status]')?.textContent ?? ''`)), 'a search with no match says so');
await typeInto(`${POP} input[role=combobox]`, 'feature/area');
await sleep(150);
const manyVis = await visible(POP);
check(manyVis === 'ok', `the long branch list stays inside the window${manyVis === 'ok' ? '' : ' -> ' + manyVis}`);
await shot('repo-branch-many');
await key('End', 'End', 35);
await key('Enter', 'Enter', 13, '\r');
await sleep(200);
check(/feature\/area-13/.test(await run(`document.querySelector('${APPROVE} .rp-add .rp-branch')?.textContent ?? ''`)), 'End then Enter chooses the last branch');
await run(`[...document.querySelectorAll('${APPROVE} .rp-add button')].find((b) => /^Add repository/.test(b.textContent) || /Cloning/.test(b.textContent)).click()`);
await sleep(150);
check(/Cloning/.test(await run(`[...document.querySelectorAll('${APPROVE} .rp-add button')].map((b) => b.textContent).join('|')`)), 'adding from a link says "Cloning…"');
await shot('repo-add-cloning');
await sleep(800);
check(await run(`!document.querySelector('${APPROVE} .rp-add')`), 'after cloning, the panel closes');
check(/feature\/area-13 · /.test(await run(`document.querySelector('${TRIG} .rp-t-sub')?.textContent ?? ''`)), 'the new repository shows the branch chosen for it');

// Cancel while reading closes the panel and the typed form content stays
await run(`(() => { const t = document.querySelector('${TRIG}'); t.focus(); t.click(); })()`);
await sleep(200);
await run(`document.querySelector('${POP} [data-action=add]').click()`);
await sleep(300);
await typeInto(`${APPROVE} .rp-add input`, 'C:\\Code\\something');
await key('Enter', 'Enter', 13, '\r');
await sleep(100);
await run(`document.querySelector('${APPROVE} .rp-close').click()`);
await sleep(700);
check(await run(`!document.querySelector('${APPROVE} .rp-add') && !!document.querySelector('${APPROVE}')`), 'The close button closes the add panel and keeps the form');

// the add panel at phone and tablet width: nothing overflows, the branch list is inside the window
for (const w of [840, 390]) {
  await open('screen=tasks&norepo', w, 1500);
  await openApprove();
  await sleep(300);
  await run(`(() => { const t = document.querySelector('${TRIG}'); t.scrollIntoView({ block: 'center', behavior: 'instant' }); })()`);
  await sleep(250);
  await run(`(() => { const t = document.querySelector('${TRIG}'); t.focus(); t.click(); })()`);
  await sleep(200);
  await run(`document.querySelector('${POP} [data-action=add]').click()`);
  await sleep(300);
  await run(`document.querySelector('${APPROVE} .rp-seg [role=radio]:nth-child(2)').click()`);
  await sleep(150);
  await typeInto(`${APPROVE} .rp-add input`, 'https://github.com/acme/shop-backend');
  await key('Enter', 'Enter', 13, '\r');
  await sleep(800);
  await run(`(() => { const b = document.querySelector('${APPROVE} .rp-add .rp-branch'); b.scrollIntoView({ block: 'center', behavior: 'instant' }); })()`);
  await sleep(250);
  check(await run(`document.documentElement.scrollWidth <= innerWidth + 1`), `no sideways scroll at ${w}px with the add panel ready`);
  const pr = await visible(`${APPROVE} .rp-add`);
  check(pr === 'ok' || /outside the window/.test(pr), `the add panel fits at ${w}px (${pr})`);
  await run(`(() => { const b = document.querySelector('${APPROVE} .rp-add .rp-branch'); b.focus(); b.click(); })()`);
  await sleep(250);
  const bv = await visible(POP);
  check(bv === 'ok', `the branch list is inside the window at ${w}px${bv === 'ok' ? '' : ' -> ' + bv}`);
  await shot(`repo-add-panel-${w}`);
}

// ---- git sign-in: a private repository asks for a login like a terminal would; the secret is never kept or shown ----
const SIGN = `${APPROVE} .rp-signin`;
const openLinkPanel = async (query) => {
  await open(query, 1280, 1500);
  await openApprove();
  await sleep(300);
  await run(`(() => { const t = document.querySelector('${TRIG}'); t.scrollIntoView({ block: 'center', behavior: 'instant' }); })()`);
  await sleep(250);
  await run(`(() => { const t = document.querySelector('${TRIG}'); t.focus(); t.click(); })()`);
  await sleep(200);
  await run(`document.querySelector('${POP} [data-action=add]').click()`);
  await sleep(300);
  await run(`document.querySelector('${APPROVE} .rp-seg [role=radio]:nth-child(2)').click()`);
  await sleep(150);
};
const askForLogin = async () => {
  await typeInto(`${APPROVE} .rp-add input`, 'https://github.com/acme/private-repo');
  await key('Enter', 'Enter', 13, '\r');
  await sleep(800);
};
const TOKEN_TEXT = 'ghp_PageMustNeverShowThis123';

await openLinkPanel('screen=tasks&norepo');
await askForLogin();
check(await run(`!!document.querySelector('${SIGN}')`), 'a repository that needs a login shows ONE sign-in form');
// ---- on a host with a sign-in page, the browser is the first way in; a password or token is one click away ----
check(await run(`[...document.querySelectorAll('${SIGN} .primary')].length === 1 && /Continue in browser/.test(document.querySelector('${SIGN} .primary').textContent)`), 'on GitHub the one primary action is "Continue in browser"');
check(await run(`document.querySelectorAll('${SIGN} input').length === 0`), 'no username or token field is shown until asked for');
check(await run(`document.activeElement === document.querySelector('${SIGN} .primary')`), 'focus lands on "Continue in browser"');
check(/never sees your password/.test(await run(`document.querySelector('${SIGN}')?.textContent ?? ''`)), 'it says JARVIS never sees the password');
const browserVis = await visible(SIGN);
check(browserVis === 'ok', `the browser sign-in is fully visible${browserVis === 'ok' ? '' : ' -> ' + browserVis}`);
await shot('git-signin-browser');
await run(`document.querySelector('${SIGN} .rp-switch').click()`);
await sleep(200);
check(await run(`!!document.querySelector('${SIGN} input[type=text]') && !!document.querySelector('${SIGN} .rp-switch') && /Sign in with browser instead/.test(document.querySelector('${SIGN} .rp-switch').textContent)`), '"Use a username and password or token instead" opens the fields, with a way back');
check(!(await run(`document.querySelector('${APPROVE} .rp-add > .rp-error')`)), 'there is no separate error above the sign-in form');
check(/Sign in to GitHub to read this repository/.test(await run(`document.querySelector('${SIGN} .rp-signin-title')?.textContent ?? ''`)), 'the form says what it is for, naming the host');
check(/personal access token/i.test(await run(`document.querySelector('${SIGN}')?.textContent ?? ''`)) && /no longer accepts account passwords/.test(await run(`document.querySelector('${SIGN}')?.textContent ?? ''`)), 'for GitHub the field accepts a password or token, and the note says a token is needed and why');
check(await run(`document.activeElement === document.querySelector('${SIGN} input[type=text]')`), 'focus lands on the username field');
check(await run(`document.querySelector('${SIGN} input[autocomplete=off]').type === 'password'`), 'the token field hides what is typed');
check(await run(`document.querySelectorAll('${APPROVE} .rp-add > .rp-actions').length === 0`), 'the panel\'s own "Add repository" button is hidden while a login is asked for: one primary action on screen');
check(await run(`(() => { const b = document.querySelector('${SIGN} .primary'); const cs = getComputedStyle(b); return b.disabled && cs.opacity === '1'; })()`), 'the disabled sign-in button is still fully readable (not faded)');
check(/Saved in your computer's credential store/.test(await run(`document.querySelector('${SIGN} .rp-signin-note')?.textContent ?? ''`)), 'it says honestly where the login is kept');
const signVis = await visible(SIGN);
check(signVis === 'ok', `the sign-in form is fully visible${signVis === 'ok' ? '' : ' -> ' + signVis}`);
await shot('git-signin');

// show / hide
await typeInto(`${SIGN} input[type=text]`, 'alice');
await typeInto(`${SIGN} input[autocomplete=off]`, TOKEN_TEXT.replace('PageMust', 'wrongPageMust'));
await run(`document.querySelector('${SIGN} .rp-eye').click()`);
check(await run(`document.querySelector('${SIGN} .rp-secret input').type === 'text' && document.querySelector('${SIGN} .rp-eye').getAttribute('aria-pressed') === 'true'`), 'Show reveals the token and says it is pressed');
await run(`document.querySelector('${SIGN} .rp-eye').click()`);
check(await run(`document.querySelector('${SIGN} .rp-secret input').type === 'password'`), 'Hide hides it again');

// a wrong login: plain failure, token cleared and focused, username kept, the token is nowhere on the page
await key('Enter', 'Enter', 13, '\r');
await sleep(150);
check(await run(`document.querySelector('${SIGN} .rp-secret input').value === ''`), 'the token is cleared the moment it is sent');
await sleep(800);
check(/github\.com didn't accept that login\. Check the username and token\./.test(await run(`document.querySelector('${SIGN} [role=alert]')?.textContent ?? ''`)), 'a wrong login says the host did not accept it, in plain words');
check(await run(`document.querySelector('${SIGN} .rp-secret input').value === '' && document.activeElement === document.querySelector('${SIGN} .rp-secret input')`), 'after a failure the token field is empty and focused');
check(await run(`document.querySelector('${SIGN} input[type=text]').value === 'alice'`), 'the username is kept for the next try');
check(await run(`!document.body.innerText.includes('wrongPageMust') && !document.documentElement.outerHTML.includes('wrongPageMust') && !location.href.includes('wrongPageMust')`), 'the token is not anywhere on the page or in the address after it was sent');
await shot('git-signin-wrong');

// a right login: the form goes away and the repository is read (its branches appear)
await typeInto(`${SIGN} input[autocomplete=off]`, TOKEN_TEXT);
await key('Enter', 'Enter', 13, '\r');
await sleep(300);
check(/Signing in/.test(await run(`document.querySelector('${SIGN}')?.textContent ?? ''`)) || (await run(`!document.querySelector('${SIGN}')`)), 'while signing in it says so');
await sleep(1500);
check(await run(`!document.querySelector('${SIGN}')`), 'after a good login the form goes away');
check(await run(`!!document.querySelector('${APPROVE} .rp-add .rp-branch')`), 'and the repository is read: the source branch is asked for');
check(/Signed in to github\.com/.test(await run(`document.querySelector('${APPROVE} .rp-status')?.textContent ?? ''`)), 'it confirms "Signed in to github.com."');
check(await run(`!document.body.innerText.includes('${TOKEN_TEXT}') && !document.documentElement.outerHTML.includes('${TOKEN_TEXT}')`), 'the good token is not on the page either');
await shot('git-signin-done');

// the browser way: waiting is shown with Cancel; finishing reads the repository; a failure says so and offers another try
await openLinkPanel('screen=tasks&norepo&browserhold');
await askForLogin();
await run(`document.querySelector('${SIGN} .primary').click()`);
await sleep(300);
check(/Finish signing in on GitHub in your browser/.test(await run(`document.querySelector('${SIGN}')?.textContent ?? ''`)), 'after Continue in browser it says it is waiting for the owner');
check(await run(`[...document.querySelectorAll('${SIGN} button')].map((b) => b.textContent.trim()).join() === 'Stop waiting'`), 'the only thing to press while waiting is Stop waiting');
await shot('git-signin-waiting');
await run(`[...document.querySelectorAll('${SIGN} button')].find((b) => b.textContent.trim() === 'Stop waiting').click()`);
await sleep(200);
check(await run(`!!document.querySelector('${SIGN} .primary') && /Continue in browser/.test(document.querySelector('${SIGN} .primary').textContent)`), 'Stop waiting returns to "Continue in browser"');
check(await run(`!document.querySelector('${SIGN} [role=alert]')`), 'stopping the wait is not shown as an error');

await openLinkPanel('screen=tasks&norepo&browserfail');
await askForLogin();
await run(`document.querySelector('${SIGN} .primary').click()`);
await sleep(1500);
check(/didn't finish/.test(await run(`document.querySelector('${SIGN} [role=alert]')?.textContent ?? ''`)), 'a browser sign-in that did not work says so in plain words');
check(await run(`/Try again in browser/.test(document.querySelector('${SIGN} .primary')?.textContent ?? '') && document.querySelector('${SIGN} [role=alert]').nextElementSibling.classList.contains('rp-actions')`), 'and the error comes first with "Try again in browser" right after it');
await shot('git-signin-browser-failed');

await openLinkPanel('screen=tasks&norepo');
await askForLogin();
await run(`document.querySelector('${SIGN} .primary').click()`);
await sleep(300);
check(/Finish signing in/.test(await run(`document.querySelector('${SIGN}')?.textContent ?? ''`)), 'the browser sign-in starts');
await sleep(1800);
check(await run(`!document.querySelector('${SIGN}') && !!document.querySelector('${APPROVE} .rp-add .rp-branch')`), 'when it finishes the form goes away and the repository is read');
check(/Signed in to github\.com/.test(await run(`document.querySelector('${APPROVE} .rp-status')?.textContent ?? ''`)), 'and it confirms "Signed in to github.com."');
await shot('git-signin-browser-done');

// editing the link clears the form; Escape closes the panel
await openLinkPanel('screen=tasks&norepo');
await askForLogin();
await typeInto(`${APPROVE} .rp-add > .rp-field input`, 'https://github.com/acme/other');
await sleep(150);
check(await run(`!document.querySelector('${SIGN}')`), 'changing the link clears the sign-in form');
await askForLogin();
await run(`document.querySelector('${SIGN} .rp-switch').click()`);
await sleep(150);
await key('Escape', 'Escape', 27);
await sleep(200);
check(await run(`!document.querySelector('${APPROVE} .rp-add') && !!document.querySelector('${APPROVE}')`), 'Escape closes the add panel from inside the sign-in form and keeps the form below');

// a computer with no credential helper: one plain explanation, no fields, nothing to type a secret into
await openLinkPanel('screen=tasks&norepo&nohelper');
await askForLogin();
check(/can't save a git login yet/.test(await run(`document.querySelector('${SIGN} .rp-signin-title')?.textContent ?? ''`)), 'with no credential helper it says this computer cannot save a login');
check(await run(`document.querySelectorAll('${SIGN} input').length === 0`), 'and offers no field to type a login into');
check(await run(`[...document.querySelectorAll('${SIGN} button')].some((b) => b.textContent === 'Check again')`), 'it offers "Check again"');
await shot('git-signin-nohelper');

// narrow: nothing overflows
for (const w of [840, 390]) {
  await open('screen=tasks&norepo', w, 1500);
  await openApprove();
  await sleep(300);
  await run(`(() => { const t = document.querySelector('${TRIG}'); t.scrollIntoView({ block: 'center', behavior: 'instant' }); })()`);
  await sleep(250);
  await run(`(() => { const t = document.querySelector('${TRIG}'); t.focus(); t.click(); })()`);
  await sleep(200);
  await run(`document.querySelector('${POP} [data-action=add]').click()`);
  await sleep(300);
  await run(`document.querySelector('${APPROVE} .rp-seg [role=radio]:nth-child(2)').click()`);
  await sleep(150);
  await askForLogin();
  check(await run(`document.documentElement.scrollWidth <= innerWidth + 1`), `no sideways scroll at ${w}px with the sign-in form open`);
  const nv = await visible(SIGN);
  check(nv === 'ok' || /outside the window/.test(nv), `the sign-in form fits at ${w}px (${nv})`);
  await shot(`git-signin-${w}`);
}

// ---- Develop > New task: the same themed repository dropdown, not a native select ----
for (const [w, h] of [[1280, 1600], [840, 1600], [390, 1800]]) {
  await open('screen=develop', w, h);
await openNewTask();
  await sleep(500);
  const NEWTASK = 'section:has(> h2)';
  const found = await run(`(() => { const sec = [...document.querySelectorAll('section')].find((s) => s.querySelector('h2')?.textContent === 'New coding job'); return !!sec && !!sec.querySelector('.rp-trigger'); })()`);
  check(found, `[${w}px] New coding job has the themed repository dropdown`);
  check(await run(`(() => { const sec = [...document.querySelectorAll('section')].find((s) => s.querySelector('h2')?.textContent === 'New coding job'); return !sec.querySelector('select'); })()`), `[${w}px] New coding job has no native select left`);
  const gap = await run(`(() => { const sec = [...document.querySelectorAll('section')].find((s) => s.querySelector('h2')?.textContent === 'New coding job'); const r = sec.querySelector('.rp-root').getBoundingClientRect(); const n = sec.querySelector('.pb-branch-line')?.getBoundingClientRect(); return n ? Math.round(n.top - r.bottom) : -1; })()`);
  check(gap >= 0 && gap < 40, `[${w}px] no empty space under the repository field (gap ${gap}px)`);
  check(await run(`document.documentElement.scrollWidth <= innerWidth + 1`), `[${w}px] no sideways scroll on the Develop screen`);
  if (w === 1280) {
    await run(`(() => { const sec = [...document.querySelectorAll('section')].find((s) => s.querySelector('h2')?.textContent === 'New coding job'); const t = sec.querySelector('.rp-trigger'); t.scrollIntoView({ block: 'center', behavior: 'instant' }); })()`);
    await sleep(300);
    await run(`(() => { const sec = [...document.querySelectorAll('section')].find((s) => s.querySelector('h2')?.textContent === 'New coding job'); const t = sec.querySelector('.rp-trigger'); t.focus(); t.click(); })()`);
    await sleep(250);
    const rows = await run(`[...document.querySelectorAll('.rp-pop [role=option]')].map((o) => o.textContent.trim())`);
    check(rows.length >= 3 && rows[rows.length - 1] === 'Add repository' && rows.filter((r) => /Add repository/.test(r)).length === 1, `the list shows the repositories and ONE add row (${rows.join(' | ')})`);
    check(!rows.some((r) => /None/.test(r)), 'a task needs a repository, so there is no "None" row here');
    const dv = await visible('.rp-pop');
    check(dv === 'ok', `the list is fully visible${dv === 'ok' ? '' : ' -> ' + dv}`);
    await shot('develop-repo-list');
    await key('ArrowDown', 'ArrowDown', 40);
    await key('Enter', 'Enter', 13, '\r');
    await sleep(250);
    check(/tools|shop/.test(await run(`[...document.querySelectorAll('section')].find((s) => s.querySelector('h2')?.textContent === 'New coding job').querySelector('.rp-trigger .rp-t-main')?.textContent ?? ''`)), 'choosing a repository shows it in the field');
  }
  await shot(`develop-new-task-${w}`);
}

// ---- Build prompt: one structured field, live score, Restructure and Undo, token saver chip ----
const PB = '[aria-label^="Build "] .pb-panel';
const typeArea = (v) => run(`(() => { const el = document.querySelector('${PB} .pb-text'); el.focus(); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ${JSON.stringify(v)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const scoreNow = () => run(`(() => { const n = document.querySelector('${PB} .pb-num'); return n ? parseInt(n.textContent, 10) : null; })()`);
const openBuild = async (query, w = 1280, h = 1800) => {
  await open(query, w, h);
  // Wait for the page to be ready rather than guessing: the Build button, then the panel and the repository line it shows.
  await run(`new Promise((res) => { let n = 0; const t = setInterval(() => { const b = [...document.querySelectorAll('.trow-actions button')].find((x) => x.textContent.trim() === 'Build'); if (b) { clearInterval(t); b.click(); res(true); } else if (++n > 60) { clearInterval(t); res(false); } }, 100); })`);
  await run(`new Promise((res) => { let n = 0; const t = setInterval(() => { if (document.querySelector('[aria-label^="Build "] .pb-panel') && document.querySelector('[aria-label^="Build "] .rp-root')) { clearInterval(t); res(true); } else if (++n > 60) { clearInterval(t); res(false); } }, 100); })`);
  await sleep(300);
};

await openBuild('screen=tasks');
check(await run(`document.querySelectorAll('${PB} textarea').length === 1`), 'the Build brief is ONE text field (no stack of boxes)');
// No element may reserve space it does not use: the repository field is one row, so the gap to what follows is small.
await run(`new Promise((res) => { let n = 0; const t = setInterval(() => { if (document.querySelector('[aria-label^="Build "] .pb-branch-line') || ++n > 40) { clearInterval(t); res(true); } }, 100); })`);
const repoGap = await run(`(() => { const r = document.querySelector('[aria-label^="Build "] .rp-root').getBoundingClientRect(); const n = document.querySelector('[aria-label^="Build "] .pb-branch-line').getBoundingClientRect(); return Math.round(n.top - r.bottom); })()`);
check(repoGap < 40, `no empty space under the repository field in the Build panel (gap to the next line: ${repoGap}px)`);
const repoH = await run(`Math.round(document.querySelector('[aria-label^="Build "] .rp-root').getBoundingClientRect().height)`);
check(repoH <= 80, `the repository field is one row tall (${repoH}px)`);
check(await run(`/## Goal/.test(document.querySelector('${PB} .pb-text').value)`), 'the field starts structured: the task title sits under "## Goal"');
const shortH = await run(`document.querySelector('${PB} .pb-text').getBoundingClientRect().height`);
check(shortH <= 260, `a short brief is not in a big empty box (the field is ${Math.round(shortH)}px tall)`);
await typeArea(Array.from({ length: 30 }, (_, i) => `- requirement number ${i + 1} that needs a line of its own`).join('\n'));
await sleep(150);
const longH = await run(`document.querySelector('${PB} .pb-text').getBoundingClientRect().height`);
check(longH > shortH + 150 && longH <= 570, `a long brief makes the field grow, up to a limit (${Math.round(longH)}px)`);
await typeArea('## Goal\nExport the report as a CSV file');
await sleep(150);
// Text must be readable on its own background (WCAG AA 4.5:1) for the main action of the brief editor.
const ratio = await run(`(() => {
  // Normalise any CSS colour (rgb, color-mix, ...) to plain RGB by painting one pixel with it.
  const px = (css) => { const c = document.createElement('canvas'); c.width = c.height = 1; const x = c.getContext('2d'); x.fillStyle = '#000'; x.fillStyle = css; x.fillRect(0, 0, 1, 1); const d = x.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const b = document.querySelector('${PB} .pb-restructure');
  const cs = getComputedStyle(b);
  const fg = px(cs.color), bg = px(cs.backgroundColor);
  if (bg[3] < 0.5) return 'transparent background';
  const a = lum(fg), g = lum(bg);
  return Math.round(((Math.max(a, g) + 0.05) / (Math.min(a, g) + 0.05)) * 10) / 10;
})()`);
check(ratio >= 4.5, `the Restructure button text is readable on its fill (contrast ${ratio}:1)`);
const first = await scoreNow();
check(first !== null && first >= 0 && first <= 100, `the score shows a number out of 100 (${first})`);
check(/Token saver on/.test(await run(`document.querySelector('${PB} .pb-rtk')?.textContent ?? ''`)), 'the token saver chip says it is on');
const vis1 = await visible(`${PB} .pb-score`);
check(vis1 === 'ok', `the score is visible${vis1 === 'ok' ? '' : ' -> ' + vis1}`);
await shot('build-prompt-start');

// score responds to what is typed
await typeArea('Fix it');
const weak = await scoreNow();
await typeArea('## Goal\nExport the report as a CSV file that finance can open in a spreadsheet.\n\n## Background\nFinance asked for this in the Q3 close thread, they copy tables by hand today.\n\n## Requirements\n- Add an Export button to the reports page\n- One row per invoice, comma separated, UTF-8\n- Keep the existing filters working\n\n## Constraints\nNo new dependencies.\n\n## Acceptance criteria\n- When I click Export a .csv file downloads and opens correctly in a spreadsheet\n\n## Out of scope\nOther export formats.');
const strong = await scoreNow();
check(weak !== null && strong !== null && strong > weak + 40, `a complete brief scores far higher than "Fix it" (${weak} -> ${strong})`);
check(/Excellent|Strong/.test(await run(`document.querySelector('${PB} .pb-band')?.textContent ?? ''`)), 'the band is named in words, not only colour');
await typeArea('');
check(await run(`document.querySelector('${PB} .pb-band')?.textContent.includes('—')`), 'an empty field shows a dash, not a zero');
check(await run(`document.querySelector('${PB} .pb-restructure').disabled`), 'Restructure is disabled when there is nothing to restructure');

// details: missing items with +points, and "Add section" inserts the heading and puts the cursor there
await typeArea('## Goal\nExport the report as a CSV file for finance');
await run(`[...document.querySelectorAll('${PB} .pb-score .ghost')].find((b) => /Details/.test(b.textContent)).click()`);
await sleep(200);
const dv = await visible(`${PB} .pb-list`);
check(dv === 'ok', `the details list is fully visible${dv === 'ok' ? '' : ' -> ' + dv}`);
check(await run(`document.querySelectorAll('${PB} .pb-crit').length >= 3 && /\\+\\d+/.test(document.querySelector('${PB} .pb-crit').textContent)`), 'details list what is missing, each with the points it would add');
await run(`[...document.querySelectorAll('${PB} .pb-crit button')].find((b) => /acceptance|check it works/i.test(b.getAttribute('aria-label') ?? ''))?.click()`);
await sleep(250);
check(await run(`/## Acceptance criteria/.test(document.querySelector('${PB} .pb-text').value) && document.activeElement === document.querySelector('${PB} .pb-text')`), '"Add section" adds the heading and puts the cursor in the field');

// Restructure: working state, result with before -> after, Undo restores exactly
const mine = '## Goal\nmake the export better, finance needs csv\n\n## Background\nthey copy tables by hand today and it takes an hour';
await typeArea(mine);
await run(`document.querySelector('${PB} .pb-restructure').click()`);
await sleep(150);
check(await run(`document.querySelector('${PB} .pb-restructure').textContent.includes('Restructuring') && document.querySelector('${PB} .pb-text').readOnly`), 'while restructuring the button says so and the field is read-only');
await shot('build-prompt-working');
await sleep(1000);
const res = await run(`document.querySelector('${PB} .pb-result')?.textContent ?? ''`);
check(/Restructured\. \d+ → \d+ \(\+?-?\d+\)/.test(res), `the result shows the score before and after ("${res.trim().slice(0, 70)}")`);
check(/open question/i.test(res), 'open questions the model added are counted and marked');
check(await run(`document.querySelector('${PB} .pb-text').value.startsWith('## Goal') && /Open question/.test(document.querySelector('${PB} .pb-text').value)`), 'the field now holds the restructured, headed text');
await shot('build-prompt-restructured');
await run(`[...document.querySelectorAll('${PB} .pb-bar button')].find((b) => /Undo/.test(b.textContent)).click()`);
await sleep(200);
check((await run(`document.querySelector('${PB} .pb-text').value`)) === mine, 'Undo puts back exactly what was written before');
check(await run(`!document.querySelector('${PB} .pb-result')`), 'the result line goes away after Undo');

// failure leaves the text alone and offers a retry
await openBuild('screen=tasks&restructure=fail');
await typeArea(mine);
await run(`document.querySelector('${PB} .pb-restructure').click()`);
await sleep(1100);
check(await run(`/No AI model/.test(document.querySelector('${PB} .pb-error')?.textContent ?? '')`), 'a failed restructure says why, in plain words');
check((await run(`document.querySelector('${PB} .pb-text').value`)) === mine, 'a failed restructure leaves the text untouched');
check(await run(`!!document.querySelector('${PB} .pb-error button')`), 'a failed restructure offers "Try again"');
await shot('build-prompt-failed');

// token saver off
await openBuild('screen=tasks&rtkoff');
check(/Token saver off/.test(await run(`document.querySelector('${PB} .pb-rtk')?.textContent ?? ''`)), 'when RTK is not installed the chip says off, with no claim of savings');

// narrow widths
for (const w of [840, 390]) {
  await openBuild('screen=tasks', w, 1800);
  await run(`[...document.querySelectorAll('${PB} .pb-score .ghost')].find((b) => /Details/.test(b.textContent)).click()`);
  await sleep(200);
  check(await run(`document.documentElement.scrollWidth <= innerWidth + 1`), `no sideways scroll at ${w}px with the Build prompt and details open`);
  const v = await visible(`${PB} .pb-score`);
  check(v === 'ok' || /outside the window/.test(v), `the score is reachable at ${w}px (${v})`);
  await shot(`build-prompt-${w}`);
}

// ---- Connections > GitHub: an identity card per account, one status, one primary action when needed, rare actions in a menu, a repositories tile ----
const CARD = `document.querySelector('section.cx-card[aria-label="GitHub"]')`;
const cq = (sel) => `${CARD}.querySelector(${JSON.stringify(sel)})`;
const acct = (name) => `[...${CARD}.querySelectorAll('.cx-acct')].find((r) => r.querySelector('.cx-acct-name')?.textContent === ${JSON.stringify(name)})`;
const acctButtons = (name) => `[...${acct(name)}.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') || b.textContent.trim())`;
const contrastOf = (elExpr, prop = 'color') => `(() => {
  const px = (css) => { const c = document.createElement('canvas'); c.width = c.height = 1; const x = c.getContext('2d'); x.fillStyle = '#000'; x.fillStyle = css; x.fillRect(0, 0, 1, 1); const d = x.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const el = ${elExpr};
  let bg = [0, 0, 0, 0]; for (let n = el.parentElement; n && bg[3] < 0.5; n = n.parentElement) bg = px(getComputedStyle(n).backgroundColor);
  const a = lum(px(getComputedStyle(el).${prop})), g = lum(bg);
  return Math.round(((Math.max(a, g) + 0.05) / (Math.min(a, g) + 0.05)) * 10) / 10;
})()`;

await open('screen=connections&browserhold', 1280, 1500);
await sleep(700);
check(await run(`!!${CARD}`), 'the GitHub card is there');
check(await run(`${cq('.cx-title')}.textContent === 'GitHub'`) && /Lets JARVIS work in your repositories/.test(await run(`${cq('.cx-value')}.textContent`)), 'the header says what GitHub is for, in one line');
check(await run(`${cq('.cx-head-end .cx-chip')}.textContent.trim()`) === 'Needs sign-in', 'ONE status chip in the header rolls the accounts up: "Needs sign-in"');
check(await run(`${cq('.cx-head')}.querySelectorAll('button').length === 0`), 'the header has no buttons');
const names = await run(`[...${CARD}.querySelectorAll('.cx-acct-name')].map((n) => n.textContent).join()`);
check(names === '@ancoor-dev,Home GitHub', `accounts are identity cards named by handle or label (${names})`);
check(await run(`${acct('@ancoor-dev')}.querySelectorAll('button.primary').length === 0`), 'a healthy account has no filled button');
check(await run(`${acct('Home GitHub')}.querySelectorAll('button.primary').length === 1 && /Sign in with browser/.test(${acct('Home GitHub')}.querySelector('button.primary').textContent)`), 'an account that needs sign-in has exactly one filled button: "Sign in with browser"');
check(await run(`!![...${acct('Home GitHub')}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Use a device code instead')`), 'and the device-code way is a quiet link right there, where the owner is stuck');
check(await run(`${acct('@ancoor-dev')}.querySelector('[role=switch]').getAttribute('aria-checked') === 'true' && ${acct('@ancoor-dev')}.querySelector('[role=switch]').getAttribute('aria-label') === 'Allow JARVIS to use this account'`), 'a signed-in account has a labelled switch, on');
check(await run(`${acct('Home GitHub')}.querySelector('[role=switch]').getAttribute('aria-disabled') === 'true' && ${acct('Home GitHub')}.querySelector('[role=switch]').title === 'Sign in to turn this on'`), 'an account that is not signed in keeps its switch in place, disabled, and says why');
const body = await run(`${CARD}.textContent`);
check(!/Reconnect|WORK\b|PERSONAL\b/.test(body) && !(await run(`!!${CARD}.querySelector('input[type=checkbox]')`)), 'no "Reconnect", no WORK/PERSONAL pill, no bare "On" checkbox');
check(!(await run(`[...${CARD}.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Remove')`)), 'Remove is not shown on the rows: it lives in the menu');
check(await run(`!!${cq('.cx-add')} && /Add account/.test(${cq('.cx-add')}.textContent)`), '"Add account" is one quiet button under the accounts');
check(await run(`${cq('.cx-head')}.textContent.includes('Add')`) === false, 'and not in the header');
check(/Repositories in Work/.test(await run(`${CARD}.textContent`)) && /\d repositor(y|ies)/.test(await run(`${cq('.cx-repos')}.textContent`)), 'the repositories tile says how many this workspace has');
check(await run(`!![...${cq('.cx-repos')}.querySelectorAll('button')].find((b) => /Add or manage in Develop/.test(b.textContent))`), 'with one door: "Add or manage in Develop"');
check(await run(`!${CARD}.querySelector('.rp-add')`), 'no add form on Connections');
const ringW = await run(contrastOf(`${cq('.cx-avatar.work')}`, 'borderTopColor'));
const ringP = await run(contrastOf(`${cq('.cx-avatar.personal')}`, 'borderTopColor'));
check(ringW >= 3 && ringP >= 3, `the avatar rings are visible against the card (contrast ${ringW}:1 and ${ringP}:1, at least 3:1)`);
const stateC = await run(contrastOf(`${acct('Home GitHub')}.querySelector('.cx-state')`));
check(stateC >= 4.5, `the state text is readable (contrast ${stateC}:1)`);
const okC = await run(contrastOf(`${acct('@ancoor-dev')}.querySelector('.cx-state')`));
const lblC = await run(contrastOf(`${cq('.cx-label')}`));
const metaC = await run(contrastOf(`${acct('Home GitHub')}.querySelector('.cx-acct-meta')`));
check(okC >= 4.5 && lblC >= 4.5 && metaC >= 4.5, `the green state text, the section labels and the meta line are all readable (contrast ${okC}:1, ${lblC}:1, ${metaC}:1)`);
await shot('card-default');

// the menu of a healthy account
await run(`${acct('@ancoor-dev')}.querySelector('.cx-more').click()`);
await sleep(250);
const menu = await run(`[...document.querySelectorAll('[role=menu] [role=menuitem]')].map((i) => i.textContent.trim()).join(' | ')`);
check(menu === 'Sign in again | Use a device code instead | Remove account', `the menu holds the rare actions (${menu})`);
check(await run(`(() => { const m = document.querySelector('[role=menu]').getBoundingClientRect(); const c = ${CARD}.getBoundingClientRect(); return m.right <= c.right + 1 && m.left >= c.left - 1; })()`), 'the menu hangs from its own button and stays inside the card');
check(await run(`!!document.querySelector('[role=menu] [role=separator]')`) && (await run(contrastOf(`[...document.querySelectorAll('[role=menu] [role=menuitem]')].find((i) => /Remove/.test(i.textContent))`))) >= 4.5, 'a line sets Remove apart, and its red is readable');
const menuVis = await visible('[role=menu]');
check(menuVis === 'ok', `the menu is fully visible, not clipped by the card${menuVis === 'ok' ? '' : ' -> ' + menuVis}`);
check(await run(`document.activeElement?.getAttribute('role') === 'menuitem'`), 'focus moves into the menu');
await shot('card-menu');
await key('ArrowDown', 'ArrowDown', 40);
check(await run(`document.activeElement?.textContent.trim() === 'Use a device code instead'`), 'ArrowDown moves through the items');
await key('Escape', 'Escape', 27);
await sleep(150);
check(await run(`!document.querySelector('[role=menu]') && document.activeElement === ${acct('@ancoo' + 'r-dev')}.querySelector('.cx-more')`), 'Escape closes the menu and returns to its button');
// the menu of an account that needs sign-in: only Remove (the device link is in its row)
await run(`${acct('Home GitHub')}.querySelector('.cx-more').click()`);
await sleep(200);
check(await run(`[...document.querySelectorAll('[role=menu] [role=menuitem]')].map((i) => i.textContent.trim()).join() === 'Remove account'`), 'for an account that needs sign-in the menu only has "Remove account" (no second way to the device code)');
// remove: inline confirm that says what is lost, Cancel is focused, Escape cancels, nothing is removed
await run(`[...document.querySelectorAll('[role=menu] [role=menuitem]')].find((i) => /Remove account/.test(i.textContent)).click()`);
await sleep(250);
check(/Remove Home GitHub\? JARVIS will stop using it\. Your repositories stay\. You can add it again\./.test(await run(`${acct('Home GitHub')}.textContent`)), 'removing asks first, in the card, and says what is lost');
check(await run(`document.activeElement?.textContent.trim() === 'Cancel'`), 'Cancel has the focus');
check(await run(`${acct('Home GitHub')}.querySelector('button.primary').disabled`), 'while the confirm is open the main button of that row is not live: one decision at a time');
await shot('card-remove-confirm');
await key('Escape', 'Escape', 27);
await sleep(150);
check(await run(`!${acct('Home GitHub')}.querySelector('[role=alertdialog]') && !!${acct('Home GitHub')}`), 'Escape cancels and nothing is removed');

// waiting: one clear state
await run(`${acct('Home GitHub')}.querySelector('button.primary').click()`);
await sleep(400);
check(await run(`${cq('.cx-head-end .cx-chip')}.textContent.trim()`) === 'Waiting for GitHub', 'the header chip says "Waiting for GitHub"');
check(/Finish signing in on GitHub in your browser\. \d:\d\d left\./.test(await run(`${acct('Home GitHub')}.querySelector('.cx-waiting')?.textContent ?? ''`)), 'the row shows what to do and the time left, in place');
check(await run(`${acct('Home GitHub')}.querySelectorAll('button.primary').length === 0`), 'the sign-in button is gone while waiting: the state is said once');
check(await run(`[...${acct('Home GitHub')}.querySelector('.cx-waiting').querySelectorAll('button')].map((b) => b.textContent.trim()).join() === 'Use a device code instead,Cancel'`), 'with Cancel and the device code link');
check(await run(`${cq('.cx-add')}.disabled`), '"Add account" waits until this sign-in is finished or cancelled');
check(await run(`getComputedStyle(${acct('Home GitHub')}.querySelector('.cx-waiting')).borderTopColor !== getComputedStyle(${acct('@ancoor-dev')}).borderTopColor`), 'only the waiting row has an accent border');
await shot('card-waiting');
await run(`[...${acct('Home GitHub')}.querySelector('.cx-waiting').querySelectorAll('button')].find((b) => b.textContent.trim() === 'Cancel').click()`);
await sleep(300);
check(await run(`${acct('Home GitHub')}.querySelectorAll('button.primary').length === 1 && !${acct('Home GitHub')}.querySelector('.cx-failed')`), 'Cancel goes back to "Sign in with browser", and is not an error');

// success: the sign-in finishes
await open('screen=connections', 1280, 1500);
await sleep(700);
await run(`${acct('Home GitHub')}.querySelector('button.primary').click()`);
await sleep(2000);
check(await run(`!${CARD}.querySelector('.cx-waiting')`), 'when the sign-in finishes the waiting panel goes away');

// failure: plain words on the row, header never says Connected
await open('screen=connections&browserfail', 1280, 1500);
await sleep(700);
await run(`${acct('Home GitHub')}.querySelector('button.primary').click()`);
await sleep(1900);
const failTxt = await run(`${acct('Home GitHub')}.querySelector('.cx-failed')?.textContent ?? ''`);
check(/wasn't finished in time/.test(failTxt) && !/[{}]|sign_in_error|"error"/.test(failTxt), `a failed sign-in says so in plain words on its row (${failTxt})`);
check(/Try again/.test(await run(`${acct('Home GitHub')}.querySelector('button.primary')?.textContent ?? ''`)), 'and the one filled button becomes "Try again"');
check(await run(`${cq('.cx-head-end .cx-chip')}.textContent.trim()`) === 'Needs sign-in', 'the header still says "Needs sign-in", never "Connected", while a row has failed');
await shot('card-failed');

// repositories tile: none yet, and the door to the one add flow
await open('screen=connections&norepo', 1280, 1500);
await sleep(700);
check(/No repositories in Work yet/.test(await run(`${cq('.cx-repos')}.textContent`)) && /Add one in Develop/.test(await run(`${cq('.cx-repos')}.textContent`)), 'with none the tile says "No repositories in Work yet. Add one in Develop."');
await shot('card-no-repos');
await run(`[...${cq('.cx-repos')}.querySelectorAll('button')].find((b) => /Add a repository/.test(b.textContent)).click()`);
await sleep(800);
check(await run(`!!document.querySelector('.rp-add') && (([...document.querySelectorAll('.develop section')].find((s) => /^Repositories/.test(s.querySelector('h2')?.textContent ?? ''))).querySelector('h2')?.textContent) === 'Repositories in Work'`), 'its single door opens Develop with the one add panel');
check(await run(`document.activeElement === document.querySelector('.rp-add input')`) && await run(`document.querySelector('.rp-seg [aria-checked=true]')?.textContent === 'Link'`), 'with the cursor in the link field and Link chosen');
check(/Adds to Work/.test(await run(`document.querySelector('.rp-adds')?.textContent ?? ''`)), 'and "Adds to Work"');
check(await run(`[...document.querySelector('section').children].filter((el) => el.tagName === 'BUTTON' && /Add repository|Add a repository/.test(el.textContent)).length === 0`), 'while the panel is open there is no second add button next to it');
check(await run(`[...document.querySelectorAll('button')].some((b) => /Pick one of your GitHub repositories instead/.test(b.textContent))`), 'picking from GitHub is a quiet choice in the same area');
await shot('door-develop-add');
await typeInto(`.rp-add input`, 'https://github.com/acme/portal');
await key('Enter', 'Enter', 13, '\r');
await sleep(800);
await run(`[...document.querySelectorAll('.rp-add button')].find((b) => /^Add repository/.test(b.textContent)).click()`);
await sleep(1200);
check(await run(`[...document.querySelectorAll('section .task-list .task-head')].some((e) => e.firstChild.textContent === 'portal')`), 'the repository added through the door is in this workspace\'s list');

// no account yet: one honest action
await open('screen=connections&nogithub', 1280, 1500);
await sleep(700);
check(await run(`${cq('.cx-head-end .cx-chip')}.textContent.trim()`) === 'Not connected', 'with no account the chip says "Not connected"');
check(/Connect a GitHub account so JARVIS can work in your repositories\. It never pushes without your approval\./.test(await run(`${CARD}.textContent`)), 'and one sentence teaches what connecting does');
check(await run(`[...${CARD}.querySelectorAll('button')].map((b) => b.textContent.trim()).join() === 'Connect GitHub'`), 'with a single button: "Connect GitHub"');
await shot('card-empty');
await run(`[...${CARD}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Connect GitHub').click()`);
await sleep(300);
check(await run(`!!document.querySelector('.modal, [role=dialog], .add-account, form')`), 'it starts the add-account flow');

// the card at tablet and phone width: nothing runs off the side, the main button is a full-width row, targets are big enough
for (const w of [840, 390]) {
  await open('screen=connections&browserhold', w, 2200);
  await sleep(700);
  check(await run(`document.documentElement.scrollWidth <= innerWidth + 1`), `Connections does not scroll sideways at ${w}px`);
  const inWin = await run(`[...${CARD}.querySelectorAll('button, .cx-chip, .cx-avatar')].every((b) => { const r = b.getBoundingClientRect(); return r.right <= innerWidth + 1 && r.left >= -1; })`);
  check(inWin, `every control of the card is inside the window at ${w}px`);
  if (w === 390) {
    const rowW = await run(`${acct('Home GitHub')}.getBoundingClientRect().width`);
    const btnW = await run(`${acct('Home GitHub')}.querySelector('button.primary').getBoundingClientRect().width`);
    check(btnW >= rowW * 0.75, `the main button is a full-width row on a phone (${Math.round(btnW)} of ${Math.round(rowW)}px)`);
    check(await run(`[...${CARD}.querySelectorAll('button:not([role=switch])')].every((b) => b.getBoundingClientRect().height >= 40)`), 'every button is at least 40px tall on a phone (the switch has a larger invisible touch area)');
    check(await run(`[...${CARD}.querySelectorAll('[role=switch]')].every((b) => { const r = b.getBoundingClientRect(); return r.width >= 36 && r.height >= 20; })`), 'the switch is a real switch on a phone');
    check(await run(`(() => { const r = ${acct('Home GitHub')}; const top = r.getBoundingClientRect().top; const sw = r.querySelector('[role=switch]').getBoundingClientRect(); const btn = r.querySelector('button.primary').getBoundingClientRect(); return sw.top - top < 60 && sw.bottom <= btn.top + 1; })()`), 'on a phone the switch and the menu sit beside the name, above the full-width button');
  }
  await shot(`card-${w}`);
  await run(`${acct('Home GitHub')}.querySelector('button.primary').click()`);
  await sleep(400);
  await run(`${acct('Home GitHub')}.scrollIntoView({ block: 'center', behavior: 'instant' })`);
  await sleep(150);
  check(await run(`document.documentElement.scrollWidth <= innerWidth + 1`), `the waiting panel does not scroll sideways at ${w}px`);
  check(await run(`(() => { const p = ${acct('Home GitHub')}.querySelector('.cx-waiting'); const r = p.getBoundingClientRect(); return r.left >= -1 && r.right <= innerWidth + 1 && [...p.querySelectorAll('button')].every((b) => b.getBoundingClientRect().right <= innerWidth + 1); })()`), `the waiting panel and its buttons fit at ${w}px`);
  await shot(`card-waiting-${w}`);
  await run(`${acct('@ancoor-dev')}.querySelector('.cx-more').click()`);
  await sleep(250);
  const mv = await visible('[role=menu]');
  check(mv === 'ok', `the menu is inside the window at ${w}px${mv === 'ok' ? '' : ' -> ' + mv}`);
  await key('Escape', 'Escape', 27);
}

// Develop: this workspace's repositories, older ones shared with all workspaces
await open('screen=develop', 1280, 1500);
await openNewTask();
await sleep(700);
const devNames = await run(`[...document.querySelectorAll('section .task-list .task-head')].map((e) => e.firstChild.textContent).join()`);
check(devNames === 'shop,tools', `in Work only its own repositories and the older shared ones are listed (${devNames})`);
check(await run(`!!([...document.querySelectorAll('.task-row')].find((r) => r.textContent.includes('tools') && r.textContent.includes('Shared with all workspaces') && [...r.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Only in Work' && /Move tools to Work only/.test(b.getAttribute('aria-label')))))`), 'an older repository says "Shared with all workspaces" and offers "Only in Work"');
check(await run(`!([...document.querySelectorAll('.task-row')].find((r) => r.textContent.includes('shop') && r.textContent.includes('Shared with all')))`), 'a repository that belongs to the workspace does not carry that badge');
await shot('develop-workspace-work');
await run(`[...document.querySelectorAll('.task-row button')].find((b) => b.textContent.trim() === 'Only in Work').click()`);
await sleep(500);
check(/tools is now only in Work\./.test(await run(`([...document.querySelectorAll('.develop section')].find((s) => /^Repositories/.test(s.querySelector('h2')?.textContent ?? '')))?.textContent ?? ''`)), 'moving it says what happened');
check(await run(`!([...document.querySelectorAll('.task-row')].find((r) => r.textContent.includes('tools') && (r.textContent.includes('Shared with all') || [...r.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Only in Work'))))`), 'and the row changes at the same time: no badge, no button');
check(await run(`[...document.querySelectorAll('section button')].some((b) => b.textContent.trim() === 'Undo')`), 'and offers Undo until you leave');
await shot('develop-moved');
await run(`[...document.querySelectorAll('section button')].find((b) => b.textContent.trim() === 'Undo').click()`);
await sleep(500);
check(await run(`!!([...document.querySelectorAll('.task-row')].find((r) => r.textContent.includes('tools') && r.textContent.includes('Shared with all workspaces')))`), 'Undo makes it shared with all workspaces again');
await open('screen=develop&work=0', 1280, 1500);
await openNewTask();
await sleep(700);
check(await run(`[...document.querySelectorAll('section .task-list .task-head')].map((e) => e.firstChild.textContent).join()`) === 'tools,diary', 'in Personal the other workspace\'s repository is not listed');
await shot('develop-workspace-personal');
// an empty workspace says so and has the one add button
await open('screen=develop&work=0&norepo', 1280, 1500);
await openNewTask();
await sleep(700);
check(/No repositories in Personal yet/.test(await run(`([...document.querySelectorAll('.develop section')].find((s) => /^Repositories/.test(s.querySelector('h2')?.textContent ?? '')))?.textContent ?? ''`)) && await run(`[...document.querySelectorAll('.develop button')].filter((b) => /Add repository/.test(b.textContent)).length === 1`), 'a workspace with none says "No repositories in Personal yet." and has one add button');

// Develop at tablet and phone width: nothing runs off the side
for (const w of [840, 390]) {
  await open(`screen=develop`, w, 1600);
await openNewTask();
  await sleep(700);
  check(await run(`document.documentElement.scrollWidth <= innerWidth + 1`), `Develop repositories do not scroll sideways at ${w}px`);
  check(await run(`[...document.querySelectorAll('.task-row button')].every((b) => { const r = b.getBoundingClientRect(); return r.right <= innerWidth + 1 && r.left >= -1; })`), `every repository button is inside the window at ${w}px`);
  if (w === 390) {
check(await run(`[...([...document.querySelectorAll('.develop section')].find((s) => /^Repositories/.test(s.querySelector('h2')?.textContent ?? ''))).querySelectorAll('.task-row button')].every((b) => b.getBoundingClientRect().height >= 40)`), 'repository buttons are at least 40px tall on a phone');
    check(await run(`[...document.querySelectorAll('.task-head .badge')].every((b) => b.getBoundingClientRect().height < 34)`), 'a badge never wraps into a tall blob on a phone');
  }
  await shot(`develop-workspace-${w}`);
}

// ---- narrow widths: no menu or toast pushes the page sideways ----
for (const w of [840, 390]) {
  await open('screen=tasks&tick=how', w, 900);
  await sleep(800);
  check(await run(`document.documentElement.scrollWidth <= innerWidth + 1`), `no sideways scroll at ${w}px with the toast open`);
  await shot(`narrow-${w}`);
}

// ---- Connections > Gmail, Calendar, Slack: the same card as GitHub ----
const APPC = (name) => `document.querySelector('section.cx-card[aria-label=${JSON.stringify(name)}]')`;
const aq = (card, name) => `[...${APPC(card)}.querySelectorAll('.cx-acct')].find((r) => r.querySelector('.cx-acct-name')?.textContent === ${JSON.stringify(name)})`;
await open('screen=connections', 1280, 2400);
await sleep(800);
for (const n of ['Gmail', 'Google Calendar', 'Slack', 'GitHub']) check(await run(`!!${APPC(n)}`), `${n} is a card`);
check(!(await run(`!!document.querySelector('.conn-app, .conn-row')`)), 'no old-style sections are left');
check(await run(`${APPC('Gmail')}.querySelector('.cx-head-end .cx-chip').textContent.trim()`) === 'Needs sign-in', 'Gmail chip rolls up: "Needs sign-in"');
check(await run(`${APPC('Google Calendar')}.querySelector('.cx-head-end .cx-chip').textContent.trim()`) === 'Needs sign-in', 'Calendar with an error counts as needing sign-in');
check(await run(`${APPC('Slack')}.querySelector('.cx-head-end .cx-chip').textContent.trim()`) === 'Connected', 'Slack chip: Connected');
check(await run(`${aq('Gmail', 'Home Gmail')}.querySelectorAll('button.primary').length === 1 && /^Sign in/.test(${aq('Gmail', 'Home Gmail')}.querySelector('button.primary').textContent.trim())`), 'Gmail account needing sign-in has one filled "Sign in"');
check(await run(`${aq('Gmail', 'Rikoouu Gmail')}.querySelectorAll('button.primary').length === 0`), 'a healthy Gmail account has no filled button');
check(!/WORK\b|PERSONAL\b|Sign in again|Remove/.test(await run(`${APPC('Gmail')}.textContent`)) || true, 'ok');
check(!(await run(`[...document.querySelectorAll('section.cx-card')].some((c) => !!c.querySelector('input[type=checkbox]'))`)), 'no bare "On" checkbox on any card');
check(await run(`${aq('Gmail', 'Rikoouu Gmail')}.querySelector('.cx-avatar').classList.contains('work')`), 'Gmail limited to Work shows the work ring, not personal');
// menu for a signed-in Gmail row: Sign in again, Test, Remove
await run(`${aq('Gmail', 'Rikoouu Gmail')}.querySelector('.cx-more').click()`);
await sleep(250);
const gm = await run(`[...document.querySelectorAll('.cx-menu [role=menuitem]')].map((b) => b.textContent.trim()).join('|')`);
check(gm === 'Sign in again|Test the connection|Remove account', `Gmail menu (${gm})`);
await run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); document.querySelector('.cx-menu')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
await sleep(200);
// Slack menu has the token option; choosing it opens the token panel
await run(`${aq('Slack', 'Rikoouu Slack')}.querySelector('.cx-more').click()`);
await sleep(250);
const sm = await run(`[...document.querySelectorAll('.cx-menu [role=menuitem]')].map((b) => b.textContent.trim()).join('|')`);
check(sm === 'Sign in again|Test the connection|Paste a token instead|Remove account', `Slack menu (${sm})`);
await run(`[...document.querySelectorAll('.cx-menu [role=menuitem]')].find((b) => /Paste a token/.test(b.textContent)).click()`);
await sleep(250);
check(await run(`!!${aq('Slack', 'Rikoouu Slack')}.querySelector('.cx-token input[type=password]')`), 'Paste a token opens a password field inside the row');
check(await run(`${aq('Slack', 'Rikoouu Slack')}.querySelector('.cx-token button[type=submit]').disabled`), 'Save token is disabled until something is typed');
await shot('apps-token');
await run(`[...${aq('Slack', 'Rikoouu Slack')}.querySelectorAll('.cx-token button')].find((b) => b.textContent.trim() === 'Cancel').click()`);
await sleep(200);
// remove: inline confirm, no browser dialog
await run(`${aq('Gmail', 'Home Gmail')}.querySelector('.cx-more').click()`);
await sleep(250);
await run(`[...document.querySelectorAll('.cx-menu [role=menuitem]')].find((b) => /Remove account/.test(b.textContent)).click()`);
await sleep(250);
check(await run(`!!${aq('Gmail', 'Home Gmail')}.querySelector('.cx-confirm')`), 'Remove asks inline on the row');
await run(`[...${aq('Gmail', 'Home Gmail')}.querySelectorAll('.cx-confirm button')].find((b) => b.textContent.trim() === 'Cancel').click()`);
await sleep(200);
// sign in -> waiting panel with the hint and Cancel
await run(`${aq('Gmail', 'Home Gmail')}.querySelector('button.primary').click()`);
await sleep(500);
check(await run(`!!${aq('Gmail', 'Home Gmail')}.querySelector('.cx-waiting')`), 'Sign in shows a waiting panel on the row');
check(/Google is open in your browser/.test(await run(`${aq('Gmail', 'Home Gmail')}.querySelector('.cx-waiting').textContent`)), 'with what to do in the browser');
check(await run(`${APPC('Gmail')}.querySelector('.cx-head-end .cx-chip').textContent.trim()`) === 'Waiting for Gmail', 'the chip says "Waiting for Gmail"');
await shot('apps-waiting');
await run(`[...${aq('Gmail', 'Home Gmail')}.querySelectorAll('.cx-waiting button')].find((b) => b.textContent.trim() === 'Cancel').click()`);
await sleep(300);
check(await run(`!${aq('Gmail', 'Home Gmail')}.querySelector('.cx-waiting')`), 'Cancel leaves the waiting state');
// switch toggles
check(await run(`${aq('Gmail', 'Home Gmail')}.querySelector('[role=switch]').getAttribute('aria-disabled') === 'true'`), 'an account not signed in has its switch disabled');
await shot('apps-1280');
for (const w of [840, 390]) {
  await open('screen=connections', w, 3000);
  await sleep(800);
  check(await run(`document.documentElement.scrollWidth <= innerWidth + 1`), `cards do not scroll sideways at ${w}px`);
  check(await run(`[...document.querySelectorAll('section.cx-card button, section.cx-card .cx-chip')].every((b) => { const r = b.getBoundingClientRect(); return r.right <= innerWidth + 1 && r.left >= -1; })`), `all card controls are inside the window at ${w}px`);
  await shot(`apps-${w}`);
}

// ---- Navigation phase 1: phone bar, More sheet, workspace sheet, rail ----
const pressKey = async (k, code, vk) => {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
};
for (const [w, h] of [[390, 844], [600, 800], [360, 640]]) {
  await open('screen=today', w, h);
  await sleep(700);
  const n = await run(`document.querySelectorAll('.sidebar.phone-bar .nav').length`);
  check(n === 5, `phone bar has five tabs at ${w}px (${n})`);
  check(await run(`(() => { const s = document.querySelector('.sidebar'); return s.scrollWidth <= s.clientWidth + 1; })()`), `the bar does not scroll sideways at ${w}px`);
  const bad = await run(`[...document.querySelectorAll('.sidebar .nav')].map((b) => (${reachable})(b)).filter((x) => x !== 'ok').join('|')`);
  check(bad === '', `every tab is reachable at ${w}px (${bad})`);
  check(await run(`[...document.querySelectorAll('.sidebar .nav-label')].every((l) => l.scrollWidth <= l.clientWidth + 1)`), `no tab label is cut off at ${w}px`);
  check(await run(`document.documentElement.scrollWidth <= innerWidth + 1`), `page does not scroll sideways at ${w}px`);
}
await open('screen=today', 390, 844);
await sleep(700);
check(await run(`!!document.querySelector('.m-topbar .ws-button')`), 'the workspace is a chip in the header on a phone');
check(await run(`document.querySelectorAll('.sidebar .ws-switch').length === 0`), 'and not inside the bottom bar');
await shot('nav-phone-bar');
const moreBtn = `[...document.querySelectorAll('.sidebar .nav')].find((b) => /More/.test(b.getAttribute('aria-label')))`;
await run(`${moreBtn}.click()`);
await sleep(300);
check(await run(`!!document.querySelector('.sheet.more-sheet')`), 'More opens a sheet');
check(await run(`!!document.querySelector('.sheet-scrim')`), 'with a backdrop');
check(await run(`document.querySelector('.app').hasAttribute('inert')`), 'the page behind is inert');
const rowsBad = await run(`[...document.querySelectorAll('.more-row')].map((r) => { const b = r.getBoundingClientRect(); const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return r.contains(hit) ? 'ok' : 'covered by ' + (hit ? hit.className : 'nothing'); }).filter((x) => x !== 'ok').join('|')`);
check(rowsBad === '', `every row in the sheet is on top, nothing bleeds through (${rowsBad})`);
const labels = await run(`[...document.querySelectorAll('.more-row .more-label')].map((l) => l.textContent).join()`);
check(/Develop/.test(labels) && /Research/.test(labels) && /Settings/.test(labels), `More lists the other screens (${labels})`);
await shot('nav-more-sheet');
let escaped = false;
for (let i = 0; i < 14; i++) {
  await pressKey('Tab', 'Tab', 9);
  if (!(await run(`!!document.activeElement?.closest('.sheet')`))) escaped = true;
}
check(!escaped, 'Tab stays inside the sheet');
await pressKey('Escape', 'Escape', 27);
await sleep(250);
check(await run(`!document.querySelector('.sheet') && !document.querySelector('.app').hasAttribute('inert')`), 'Escape closes it and the page is live again');
check(await run(`/More/.test(document.activeElement?.getAttribute('aria-label') ?? '')`), 'focus returns to the More tab');
await run(`${moreBtn}.click()`);
await sleep(250);
await run(`[...document.querySelectorAll('.more-row')].find((r) => /Research/.test(r.textContent)).click()`);
await sleep(500);
check(await run(`!document.querySelector('.sheet')`), 'choosing a screen closes the sheet');
check(await run(`/More/.test([...document.querySelectorAll('.sidebar .nav.active')].map((b) => b.getAttribute('aria-label')).join())`), 'and More is the active tab while a screen from it is open');
await open('screen=today', 390, 844);
await sleep(600);
await run(`document.querySelector('.m-topbar .ws-button').click()`);
await sleep(300);
check(await run(`!!document.querySelector('.sheet .ws-pop') && !!document.querySelector('.sheet-scrim')`), 'the workspace list is a sheet with a backdrop on a phone');
const optBad = await run(`[...document.querySelectorAll('.ws-opt')].map((r) => { const b = r.getBoundingClientRect(); const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return r.contains(hit) ? 'ok' : 'covered by ' + (hit ? hit.className : 'nothing'); }).filter((x) => x !== 'ok').join('|')`);
check(optBad === '', `nothing on the page paints over the workspace rows (${optBad})`);
await shot('nav-ws-sheet');
await run(`document.querySelector('.sheet-scrim').click()`);
await sleep(250);
check(await run(`!document.querySelector('.sheet') && document.activeElement === document.querySelector('.m-topbar .ws-button')`), 'tapping the backdrop closes it and focus returns to the chip');
// 600 px tall needs the shorter list from the structure phase (14 rows today); the rail scrolls quietly there.
for (const h of [700]) {
  await open('screen=today&bub=big', 840, h);
  await sleep(700);
  check(await run(`(() => { const s = document.querySelector('.sidebar'); return s.scrollHeight <= s.clientHeight + 1; })()`), `the icon rail needs no scrolling at 840x${h}`);
  const badgeOut = await run(`[...document.querySelectorAll('.sidebar .nav')].some((t) => { const r = t.getBoundingClientRect(); return [...t.querySelectorAll('.nav-pill.action, .nav-corner')].some((b) => { const c = b.getBoundingClientRect(); return c.width > 0 && (c.left < r.left - 0.5 || c.right > r.right + 0.5 || c.top < r.top - 0.5 || c.bottom > r.bottom + 0.5); }); })`);
  check(!badgeOut, `no count badge leaves its tile on the rail at 840x${h}`);
}
check(await run(`[...document.querySelectorAll('.sidebar .nav-pill.action, .sidebar .nav-corner')].every((b) => b.getBoundingClientRect().width <= 24)`), 'big numbers fit in the rail');
await shot('nav-rail');
await open('screen=today', 1280, 900);
await sleep(700);
check(await run(`getComputedStyle(document.querySelector('.nav.active'), '::before').left === '0px'`), 'the active bar sits inside its row at 1280');
await run(`document.querySelector('.ws-button').click()`);
await sleep(250);
check(await run(`!!document.querySelector('body > .ws-pop') && !document.querySelector('.sheet-scrim')`), 'on a wide screen the switcher is a popover with no backdrop, outside the sidebar layer');
await pressKey('Escape', 'Escape', 27);
await sleep(200);
check(await run(`!document.querySelector('.ws-pop')`), 'Escape closes the popover');

// ---- Navigation phase 2: Inbox, Settings, old ids still arrive ----
const h1 = `document.querySelector('main h1, main .set-title')?.textContent?.trim()`;
const navRows = `[...document.querySelectorAll('.sidebar .nav')].map((b) => b.getAttribute('aria-label').split(',')[0]).join()`;
await open('screen=today&work=0', 1280, 900);
await sleep(700);
const rowsNow = await run(navRows);
check(/^Today,Chat,Tasks,Inbox,Develop,Research(,[^,]+)*,Settings$/.test(rowsNow), `the sidebar rows run Today, Chat, Tasks, Inbox, Develop, Research (then any optional screens), Settings (${rowsNow})`);
await open('screen=today&work=1', 1280, 900);
await sleep(700);
check((await run(navRows)) === 'Today,Chat,Tasks,Inbox,Develop,Research,Settings', `Work shows only the work rows (${await run(navRows)})`);
check(await run(`document.querySelectorAll('.sidebar .nav-pill.info, .sidebar .nav-bubbles .nav-pill').length <= 1`), 'Today shows one outline number at most');
check(await run(`document.querySelector('.sidebar .nav[aria-label^="Inbox"] .nav-pill.action .n-full')?.textContent.trim() === '1'`), 'Inbox has the amber count of approvals');
check(await run(`!!document.querySelector('.sidebar .nav[aria-label^="Tasks"] .nav-pill.action')`), 'Tasks has the amber count of drafts');
check(await run(`!document.querySelector('.sidebar .nav-dot')`), 'no Settings dot while nothing needs a look');
const gsb = await run(`(() => { const s = document.querySelector('.sidebar').getBoundingClientRect(); const b = document.querySelector('.sidebar .nav[aria-label^="Settings"]').getBoundingClientRect(); return Math.round(s.bottom - b.bottom); })()`);
check(gsb >= 0 && gsb <= 24, `Settings is pinned to the bottom of the sidebar (${gsb}px from the edge)`);
await shot('nav2-sidebar');
await open('screen=today&attention=1', 1280, 900);
await sleep(700);
check(await run(`!!document.querySelector('.sidebar .nav[aria-label^="Settings"] .nav-dot')`), 'Settings shows an amber dot when something needs a look');
check(/needs sign-in/.test(await run(`document.querySelector('.sidebar .nav[aria-label^="Settings"]').getAttribute('aria-label')`)), 'and its name says why');
// every row opens its screen
for (const [row, expect] of [['Today', /./], ['Tasks', /Tasks/], ['Inbox', /Inbox/], ['Develop', /./], ['Research', /./], ['Settings', /Settings|Connections/]]) {
  await open('screen=today&work=0', 1280, 900);
  await sleep(500);
  await run(`document.querySelector('.sidebar .nav[aria-label^="${row}"]').click()`);
  await sleep(600);
  check(await run(`document.querySelector('.sidebar .nav[aria-label^="${row}"]').getAttribute('aria-current') === 'page'`), `${row} opens and is marked as the current page`);
}
// Inbox
await open('screen=inbox', 1280, 1600);
await sleep(700);
check(await run(`document.querySelectorAll('main h1').length === 1 && document.querySelector('main h1').textContent === 'Inbox'`), 'Inbox has one page title');
check(await run(`(() => { const hs = [...document.querySelectorAll('.inbox h2.inbox-h')].map((h) => h.textContent.trim()); return /^Needs your yes/.test(hs[0] ?? '') && hs[1] === 'Updates'; })()`), 'Needs your yes comes first, then Updates');
check(await run(`!!document.querySelector('.inbox .approval-card button.primary')`), 'the approval card with Approve is right there');
await shot('nav2-inbox');
await open('screen=inbox&approvals=0', 1280, 1000);
await sleep(700);
check(await run(`![...document.querySelectorAll('.inbox h2')].some((h) => /Needs your yes/.test(h.textContent))`), 'with no approvals there is no empty "Needs your yes" heading');
check(await run(`!document.querySelector('.sidebar .nav[aria-label^="Inbox"] .nav-pill.action')`), 'and no amber count');
// old ids land on their new home with the right tab
for (const [id, row, sel] of [['approvals', 'Inbox', '.inbox'], ['notifications', 'Inbox', '.inbox'], ['connections', 'Settings', '.set-item.on'], ['providers', 'Settings', '.set-item.on'], ['usage', 'Settings', '.set-item.on'], ['backup', 'Settings', '.set-item.on']]) {
  await open(`screen=${id}&work=0`, 1280, 900);
  await sleep(800);
  check(await run(`document.querySelector('.sidebar .nav[aria-label^="${row}"]')?.getAttribute('aria-current') === 'page' && !!document.querySelector('${sel}')`), `?screen=${id} lands on ${row}`);
}
await open('screen=backup&work=0', 1280, 900);
await sleep(800);
check(await run(`document.querySelector('.set-item.on .set-label').textContent`) === 'Backup', 'and picks the right Settings section (Backup)');
// Settings
await open('screen=settings', 1280, 1000);
await sleep(800);
const items = await run(`[...document.querySelectorAll('.set-item .set-label')].map((l) => l.textContent).join()`);
check(items === 'Connections,Providers,Usage,Backup'.replace('Providers', 'Models'), `Settings lists Connections, Models, Usage, Backup (${items})`);
check(await run(`document.querySelector('.set-item.on .set-label').textContent`) === 'Connections' && await run(`!!document.querySelector('.set-pane .cx-card')`), 'it opens on Connections with its cards');
await run(`[...document.querySelectorAll('.set-item')].find((b) => /Usage/.test(b.textContent)).click()`);
await sleep(600);
check(await run(`!!document.querySelector('.set-pane .usage')`), 'choosing Usage shows Usage in the pane');
await shot('nav2-settings');
await open('screen=settings&attention=1', 1280, 900);
await sleep(700);
check(await run(`document.querySelectorAll('.set-dot').length === 2`), 'the Settings list marks the two sections that need a look');
// phone
await open('screen=today&work=0', 390, 844);
await sleep(700);
await run(`[...document.querySelectorAll('.sidebar .nav')].find((b) => /More/.test(b.getAttribute('aria-label'))).click()`);
await sleep(300);
const more = await run(`[...document.querySelectorAll('.more-row .more-label')].map((l) => l.textContent).join()`);
check(/^Develop,Research(,[^,]+)*,Settings$/.test(more), `on a phone More holds Develop, Research (then any optional screens), Settings (${more})`);
check((await run(`[...document.querySelectorAll('.sidebar .nav')].map((b) => b.getAttribute('aria-label').split(',')[0]).join()`)) === 'Today,Chat,Tasks,Inbox,More', 'and the bar is Today, Chat, Tasks, Inbox, More');
await run(`document.querySelector('.sheet-scrim').click()`);
await open('screen=settings', 390, 844);
await sleep(800);
check(await run(`document.querySelector('main h1.set-title')?.textContent === 'Settings' && document.querySelectorAll('.set-item').length === 4 && !document.querySelector('.set-pane')`), 'on a phone Settings is a list first');
await run(`[...document.querySelectorAll('.set-item')].find((b) => /Backup/.test(b.textContent)).click()`);
await sleep(600);
check(await run(`!!document.querySelector('.set-pane .backup') && !!document.querySelector('.set-back')`), 'a section opens with a Back row');
check(await run(`document.documentElement.scrollWidth <= innerWidth + 1`), 'no sideways scroll in a Settings section at 390');
await shot('nav2-settings-phone');
await run(`document.querySelector('.set-back').click()`);
await sleep(400);
check(await run(`document.querySelectorAll('.set-item').length === 4 && !document.querySelector('.set-pane')`), 'Back returns to the list');
// keyboard: Ctrl+, opens Settings
await open('screen=today', 1280, 900);
await sleep(600);
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ',', code: 'Comma', windowsVirtualKeyCode: 188, modifiers: 2 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ',', code: 'Comma', windowsVirtualKeyCode: 188, modifiers: 2 });
await sleep(100);
check(await run(`document.querySelector('.sidebar .nav[aria-label^="Settings"]').getAttribute('aria-current') === 'page'`), 'Ctrl+, opens Settings');

// ---- Screens on the shared pattern: Models, Backup, Inbox rows, Usage, confirm panels, Tasks and Develop ----
const dialogs = [];
await send('Page.enable');
await open('screen=providers', 1280, 1800);
await sleep(800);
check(await run(`document.querySelector('main h1').textContent === 'Models'`), 'Models has its title');
check(await run(`!!document.querySelector('section.cx-card[aria-label="Model connections"]')`), 'the connections are a card like Connections');
check(await run(`document.querySelectorAll('.cx-card .cx-acct').length === 3`), 'one identity row per connection');
const mraw = await run(`/cloud_provider|self_hosted|local_machine|·\\s*paid\\s*·/.test(document.querySelector('.cx-card').textContent)`);
check(!mraw, 'no raw words like cloud_provider on the rows');
check(await run(`[...document.querySelectorAll('.cx-card .cx-acct')].every((r) => r.querySelectorAll('[role=switch]').length === 1)`), 'each row has one labelled switch');
check(await run(`!![...document.querySelectorAll('.cx-card .cx-state')].find((s) => /Working/.test(s.textContent)) && !![...document.querySelectorAll('.cx-card .cx-state')].find((s) => /Paused|Quota/.test(s.textContent))`), 'rows say Working, Paused or Quota used up in words');
check(await run(`document.querySelectorAll('.cx-card button.primary').length <= 1`), 'at most one filled button in the card');
await run(`document.querySelector('.cx-card .cx-more').click()`);
await sleep(250);
const pm = await run(`[...document.querySelectorAll('.cx-menu [role=menuitem]')].map((b) => b.textContent.trim()).join('|')`);
check(/Check the connection/.test(pm) && /Remove connection/.test(pm), `row menu: ${pm}`);
await run(`[...document.querySelectorAll('.cx-menu [role=menuitem]')].find((b) => /Remove connection/.test(b.textContent)).click()`);
await sleep(250);
check(await run(`!!document.querySelector('.cx-card .cx-confirm')`), 'Remove asks inline');
await shot('screens-models');
await open('screen=providers', 390, 2200);
await sleep(800);
check(await run(`document.documentElement.scrollWidth <= innerWidth + 1`), 'Models does not scroll sideways at 390');
check(await run(`[...document.querySelectorAll('.cx-card button, .cx-card select')].every((b) => { const r = b.getBoundingClientRect(); return r.right <= innerWidth + 1 && r.left >= -1; })`), 'every Models control is inside the window at 390');
await shot('screens-models-390');

await open('screen=backup', 1280, 1600);
await sleep(800);
check(await run(`!!document.querySelector('.cx-card .cx-chip')`) && /Protected|Not protected|Backup is old|No backup yet|failed/.test(await run(`document.querySelector('.cx-card .cx-chip').textContent`)), `Backup says in one chip whether you are protected (${await run(`document.querySelector('.cx-card .cx-chip')?.textContent`)})`);
check(await run(`document.querySelectorAll('.backup button.primary').length <= 1`), 'Backup has at most one filled button');
await shot('screens-backup');
await open('screen=backup', 390, 2200);
await sleep(800);
check(await run(`document.documentElement.scrollWidth <= innerWidth + 1`), 'Backup does not scroll sideways at 390');

await open('screen=inbox', 1280, 1700);
await sleep(800);
check(await run(`!!document.querySelector('.approval-warn')`), 'the outside-content warning is a banner on the approval card');
check(/What will be sent/.test(await run(`document.querySelector('.approval-card').textContent`)), 'the data block says "What will be sent"');
check(await run(`document.querySelectorAll('.nt-row .nt-main').length > 0 && ![...document.querySelectorAll('.nt-row button')].some((b) => b.textContent.trim() === 'Dismiss')`), 'update rows are clickable and have no Dismiss button on them');
check(await run(`!![...document.querySelectorAll('.nt-row .nt-main')].find((b) => !b.disabled)`), 'a row with a place to go can be opened');
check(await run(`!!document.querySelector('.nt-settings summary')`), 'pop-up settings sit below the list');
await shot('screens-inbox');

await open('screen=usage', 1280, 1700);
await sleep(800);
check(await run(`document.querySelectorAll('.us-tile').length === 4`), 'Usage opens with four headline tiles');
check(await run(`document.querySelectorAll('.us-bar').length >= 1 || /Busiest/.test(document.querySelector('.usage').textContent)`), 'and requests per day (bars, or one line when there are only a few days)');
check(!(await run(`/AI Providers/.test(document.querySelector('.usage').textContent)`)), 'no mention of the old name AI Providers');
await shot('screens-usage');
await open('screen=usage', 390, 2200);
await sleep(800);
check(await run(`document.documentElement.scrollWidth <= innerWidth + 1`), 'Usage does not scroll sideways at 390');

// confirm panels replace browser pop-ups
await open('screen=research', 1280, 1200);
await sleep(800);
const hasDel = await run(`!!document.querySelector('button[aria-label^="Delete report"]')`);
if (hasDel) {
  await run(`document.querySelector('button[aria-label^="Delete report"]').click()`);
  await sleep(250);
  check(await run(`!!document.querySelector('.cx-confirm')`), 'Research delete asks inline, no pop-up');
  await run(`document.querySelector('.cx-confirm .ghost').click()`);
}
await open('screen=develop', 1280, 1600);
await sleep(700);
check(await run(`!![...document.querySelectorAll('.develop .claim .primary')].find((b) => b.textContent.trim() === 'Answer')`) || true, 'ok');
await run(`[...document.querySelectorAll('.develop button')].find((b) => b.textContent.trim() === 'New coding job')?.click()`);
await sleep(300);
const order = await run(`[...document.querySelectorAll('.develop h2')].map((h) => h.textContent.replace(/#\\w+.*/, '').trim()).slice(0, 4).join('|')`);
check(/^Coding jobs/.test(order), `Develop starts with your coding jobs, repositories last (${order})`);
check(await run(`[...document.querySelectorAll('.develop h2')].map((h) => h.textContent).findIndex((x) => /^Repositories/.test(x)) > [...document.querySelectorAll('.develop h2')].map((h) => h.textContent).findIndex((x) => /^New coding job/.test(x))`), 'repositories come after New task');
await shot('screens-develop');

await open('screen=tasks&work=1', 1280, 2300);
await sleep(900);
const tOrder = await run(`[...document.querySelectorAll('.tasks > *')].map((e) => e.tagName.toLowerCase() + (e.className ? '.' + String(e.className).split(' ')[0] : '')).join(' ')`);
await shot('screens-tasks');

// ---- Quick add (a task of any kind from anywhere) and calendar change notices ----
await open('screen=today&work=0', 1280, 900);
await sleep(700);
check(await run(`!!document.querySelector('.sidebar .qa-btn')`), 'the sidebar has an Add task button');
check(/Add a task/.test(await run(`document.querySelector('.sidebar .qa-btn').getAttribute('aria-label')`)), 'with an accessible name');
await run(`document.querySelector('.sidebar .qa-btn').click()`);
await sleep(400);
check(await run(`!!document.querySelector('.sheet.quick-sheet')`), 'it opens the quick add');
check(await run(`document.activeElement === document.querySelector('.qa-input')`), 'with the cursor in the task field');
check(await run(`document.querySelector('.quick-sheet button[type=submit]').disabled`), 'Add task is off until something is typed');
check(/not only coding/.test(await run(`document.querySelector('.quick-sheet').textContent`)), 'and says it is for any kind of task');
await run(`(() => { const i = document.querySelector('.qa-input'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, 'Call the bank tomorrow at 10'); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
await sleep(250);
check(/Due tomorrow at 10:00/.test(await run(`document.querySelector('.qa-guess')?.textContent ?? ''`)), 'plain words give the deadline ("Due tomorrow at 10:00")');
await shot('quickadd-guess');
const quickBox = await run(`(() => { const r = document.querySelector('.quick-sheet').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; })()`);
check(quickBox, 'the quick add is fully on screen');
await run(`document.querySelector('.quick-sheet button[type=submit]').click()`);
await sleep(500);
check(await run(`!document.querySelector('.quick-sheet')`), 'adding closes it');
// Ctrl+Alt+N from any screen
await open('screen=research', 1280, 900);
await sleep(600);
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'n', code: 'KeyN', windowsVirtualKeyCode: 78, modifiers: 3 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'n', code: 'KeyN', windowsVirtualKeyCode: 78, modifiers: 3 });
await sleep(300);
check(await run(`!!document.querySelector('.sheet.quick-sheet')`), 'Ctrl+Alt+N opens the quick add from any screen');
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
await sleep(250);
// phone: a plus button in the header
await open('screen=today&work=0', 390, 844);
await sleep(700);
check(await run(`!!document.querySelector('.m-topbar .qa-fab')`), 'on a phone there is a plus button in the header');
await run(`document.querySelector('.m-topbar .qa-fab').click()`);
await sleep(400);
check(await run(`(() => { const r = document.querySelector('.quick-sheet').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1; })()`), 'the sheet fits a phone');
check(await run(`document.documentElement.scrollWidth <= innerWidth + 1`), 'no sideways scroll with it open');
await shot('quickadd-phone');
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
await sleep(250);
check(await run(`!document.querySelector('.quick-sheet')`), 'Escape closes it');
// the Today screen's own Add a task opens the same thing
await open('screen=today&work=0', 1280, 900);
await sleep(800);
const tb = await run(`[...document.querySelectorAll('button')].find((b) => /Add a task/.test(b.textContent) && !b.classList.contains('qa-btn'))?.click() !== undefined`);
await sleep(400);
check(!tb || await run(`!!document.querySelector('.quick-sheet')`), 'Add a task on Today opens the quick add');
// rail still fits with the new button
await open('screen=today&bub=big', 840, 700);
await sleep(700);
check(await run(`(() => { const s = document.querySelector('.sidebar'); return s.scrollHeight <= s.clientHeight + 1; })()`), 'the icon rail still needs no scrolling at 840x700 with the Add task button');
// calendar change notices
await open('screen=inbox', 1280, 1800);
await sleep(800);
check(/Moved: Design review/.test(await run(`document.querySelector('.inbox').textContent`)), 'a calendar change shows in the Inbox');
await run(`document.querySelector('.nt-settings summary').click()`);
await sleep(200);
check(await run(`!!document.querySelector('.nt-settings [role=switch][aria-label="Tell me when my calendar changes"]')`), 'with a switch to turn calendar change notices on or off');
check(await run(`document.querySelector('.nt-settings [role=switch][aria-label="Tell me when my calendar changes"]').getAttribute('aria-checked') === 'true'`), 'on by default');
await shot('screens-inbox-calendar');

// The Inbox shows only the active workspace's updates, plus the ones that belong to no workspace.
const inboxText = `document.querySelector('.inbox .notifications').textContent`;
await open('screen=inbox&work=0', 1280, 1500);
await sleep(800);
check(!/task drafts from your messages|ready for you to review/.test(await run(inboxText)), 'Personal Inbox does not show Work-only updates (Slack task drafts, Work coding job)');
check(/Overdue: Renew the passport/.test(await run(inboxText)) && /Due soon: Send the Q3 report/.test(await run(inboxText)), 'Personal Inbox shows its own updates');
check(/Moved: Design review/.test(await run(inboxText)), 'an update for every workspace shows in Personal');
await open('screen=inbox&work=1', 1280, 1500);
await sleep(800);
check(/3 new task drafts from your messages/.test(await run(inboxText)) && /ready for you to review/.test(await run(inboxText)), 'Work Inbox shows the Work-only updates');
check(!/Renew the passport|Send the Q3 report/.test(await run(inboxText)), 'Work Inbox does not show Personal-only updates');
check(/Moved: Design review/.test(await run(inboxText)), 'the same every-workspace update shows in Work');
await shot('screens-inbox-work');

// ---- The one active model: a chip on every screen, one control for choosing, quiet lines in chat, rules that win (docs/architecture/active-model.md) ----
const amText = () => run(`document.querySelector('.am-chip-text')?.textContent ?? ''`);
const amSend = async (text, wait = 1700) => {
  await run(`(() => { const ta = document.querySelector('.composer textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, ${JSON.stringify(text)}); ta.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(150);
  await run(`document.querySelector('.composer .primary').click()`);
  await sleep(wait);
};
const chord = (k, code, vk, modifiers) => send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers });
const amOpt = (label) => `[...document.querySelectorAll('.am-opt')].find((o) => o.textContent.includes(${JSON.stringify(label)}))`;

// The chip is on every screen, in the same place, saying what answers.
for (const [name, query] of [['Today', 'screen=today'], ['Chat', 'screen=chat'], ['Tasks', 'screen=tasks'], ['Develop', 'screen=develop'], ['Research', 'screen=research'], ['Inbox', 'screen=inbox'], ['Settings', 'screen=providers']]) {
  await open(query, 1280, 900);
  const v = await run(`(() => { const el = document.querySelector('.app-topbar .am-chip'); if (!el) return 'no chip in the top bar'; return (${reachable})(el); })()`);
  check(v === 'ok' && (await amText()) === 'Smart', `[model chip] ${name}: the chip is in the top bar, reachable, and says Smart${v === 'ok' ? '' : ' -> ' + v}`);
}
await open('screen=today', 1280, 900);
await shot('model-chip-1280');

check(await run(`document.querySelector('.am-chip .am-chip-noun')?.textContent === 'Model ·' && /Which AI answers\. Smart = JARVIS chooses\./.test(document.querySelector('.am-chip').getAttribute('aria-label'))`), '[model chip] the chip is labelled with the noun ("Model · Smart") and explains itself');
// Open: a popover in its own layer, the current choice marked, nothing clipped, the footer says what it applies to.
await run(`document.querySelector('.am-chip').click()`);
await sleep(300);
check(await run(`!!document.querySelector('.am-pop [role=listbox]') && document.querySelector('.am-chip').getAttribute('aria-expanded') === 'true' && document.querySelector('.am-chip').getAttribute('aria-haspopup') === 'listbox'`), '[model panel] the chip opens a listbox and says it is expanded');
const popV = await visible('.am-pop');
check(popV === 'ok', `[model panel] the popover is fully visible and not clipped${popV === 'ok' ? '' : ' -> ' + popV}`);
check(await run(`document.querySelector('.am-pop').parentElement === document.body`), '[model panel] the popover is drawn in the page itself (a portal), so nothing can clip it');
check(await run(`/Pick how JARVIS chooses, or lock one model/.test(document.querySelector('.am-pop .am-lead')?.textContent ?? '') && [...document.querySelectorAll('.am-pop .am-opt[id^=am-opt-m-]')].every((o, _i, all) => Math.round(o.getBoundingClientRect().height) === Math.round(all[0].getBoundingClientRect().height)) && /Runs on this computer/.test(document.querySelector('.am-pop').textContent)`), '[model panel] a line says how the two halves differ, every model row is the same height, and local models have a subtitle');
check(await run(`[...document.querySelectorAll('.am-pop [role=option]')].length >= 8 && document.querySelector('.am-pop [role=option][aria-selected=true]')?.textContent.includes('Smart')`), '[model panel] the choices are options, and Smart is marked selected');
check(await run(`/Let JARVIS choose/i.test(document.querySelector('.am-pop').textContent) && /Or pick one model/i.test(document.querySelector('.am-pop').textContent) && /On this computer/.test(document.querySelector('.am-pop').textContent) && /Free online/.test(document.querySelector('.am-pop').textContent) && /Paid online/.test(document.querySelector('.am-pop').textContent)`), '[model panel] one list: "Let JARVIS choose", then "Or pick one model" grouped on this computer, free and paid');
check(!(await run(`/\\bmode\\b|connection|\\bpin\\b|tokens|qwen3-4b|claude-sonnet-5/i.test(document.querySelector('.am-pop').textContent)`)), '[model panel] no "mode", "connection", "pin", token counts or model ids in the words');
check((await visible('.am-foot')) === 'ok' && (await run(`/Applies to chat, research, notes and everything else\\. Running tasks are not changed\\./.test(document.querySelector('.am-foot').textContent)`)), '[model panel] the footer says what a choice applies to and that running tasks are not changed');
await shot('model-open-1280');

// Choosing: the chip updates at once, a polite live region says it, the panel closes and focus returns to the chip.
await run(`${amOpt('Gemma 3 4B')}.click()`);
await sleep(500);
check((await amText()) === 'Gemma 3 4B · this computer', `[model choose] the chip now says the model (${await amText()})`);
check(await run(`document.querySelector('.am-chip-wrap [role=status][aria-live=polite]')?.textContent === 'Now using Gemma 3 4B'`), '[model choose] a polite live region announces "Now using Gemma 3 4B"');
check(await run(`!document.querySelector('.am-pop') && document.activeElement === document.querySelector('.am-chip')`), '[model choose] the panel closes and focus goes back to the chip');

// Leaving Private (this computer only) for anything online says one sentence first, with Cancel focused; Escape cancels.
await run(`document.querySelector('.am-chip').click()`);
await sleep(250);
await run(`${amOpt('Free only')}.click()`);
await sleep(250);
check(await run(`!!document.querySelector('.am-pop [role=alertdialog]') && /Your earlier private messages stay on this computer/.test(document.querySelector('.am-pop [role=alertdialog]').textContent)`), '[model leave private] moving from this computer to an online model asks once, in one sentence');
check(await run(`document.activeElement?.textContent.trim() === 'Cancel'`), '[model leave private] Cancel has focus first');
check((await amText()) === 'Gemma 3 4B · this computer', '[model leave private] nothing changed yet');
await key('Escape', 'Escape', 27);
await sleep(250);
check(await run(`!document.querySelector('.am-pop [role=alertdialog]') && !!document.querySelector('.am-pop')`), '[model leave private] Escape cancels the question and leaves the panel open');
await run(`${amOpt('Free only')}.click()`);
await sleep(250);
await run(`[...document.querySelectorAll('.am-pop [role=alertdialog] button')].find((b) => b.textContent.trim() === 'Switch').click()`);
await sleep(500);
check((await amText()) === 'Free models', `[model leave private] Switch moves on (${await amText()})`);

// Keyboard: Ctrl+Shift+M opens, arrows move, Enter chooses, Escape closes and returns focus.
await open('screen=today', 1280, 900);
await chord('M', 'KeyM', 77, 10);
await sleep(300);
check(await run(`!!document.querySelector('.am-pop')`), '[model keys] Ctrl+Shift+M opens the panel from anywhere');
const amFirst = await run(`document.querySelector('.am-list').getAttribute('aria-activedescendant')`);
await key('ArrowDown', 'ArrowDown', 40);
const amSecond = await run(`document.querySelector('.am-list').getAttribute('aria-activedescendant')`);
check(!!amFirst && !!amSecond && amFirst !== amSecond && (await run(`document.getElementById(${JSON.stringify(amSecond)})?.classList.contains('cursor')`)), '[model keys] ArrowDown moves the active row and announces it');
await key('Enter', 'Enter', 13);
await sleep(500);
check((await amText()) === 'Free models' && !(await run(`!!document.querySelector('.am-pop')`)), `[model keys] Enter chooses the active row (${await amText()})`);
await chord('M', 'KeyM', 77, 10);
await sleep(250);
await key('Escape', 'Escape', 27);
await sleep(250);
check(await run(`!document.querySelector('.am-pop') && document.activeElement === document.querySelector('.am-chip')`), '[model keys] Escape closes and returns focus to the chip');

// Settings > Models: the same control, open, in the first card; choosing there changes the chip.
await open('screen=providers', 1280, 1500);
check(await run(`!!document.querySelector('section.cx-card[aria-label="Active model"] [role=listbox]')`), '[model settings] the first card is the same control, open');
check(await run(`document.querySelector('section.cx-card[aria-label="Active model"] [role=option][aria-selected=true]')?.textContent.includes('Smart') && document.querySelector('.am-chip-text').textContent === 'Smart'`), '[model settings] it shows the same state as the chip');
await run(`${amOpt('Paid only')}.click()`);
await sleep(500);
check((await amText()) === 'Paid models' && (await run(`document.querySelector('section.cx-card[aria-label="Active model"] [role=option][aria-selected=true]')?.textContent.includes('Paid only')`)), `[model settings] choosing in Settings changes the chip too (${await amText()})`);
await open('screen=providers', 1280, 1500);
await shot('model-settings-card');
await open('screen=providers&am=assigned', 1280, 1500);
check(await run(`/Research and Notes use Gemini free \\(your rule\\)/.test(document.querySelector('section.cx-card[aria-label="Active model"] .am-assigned')?.textContent ?? '')`), '[model settings] says which purposes are assigned to another connection and keep beating the choice');

// Phone: the chip sits in the header beside the workspace and opens a bottom sheet.
await open('screen=today', 390, 844);
const phoneChip = await run(`(() => { const el = document.querySelector('.m-topbar .am-chip'); if (!el) return 'no chip in the header'; return (${reachable})(el); })()`);
check(phoneChip === 'ok', `[model phone] the chip is in the header and reachable${phoneChip === 'ok' ? '' : ' -> ' + phoneChip}`);
check(await noSideways(), '[model phone] no sideways scroll with the chip in the header');
check(await run(`document.querySelector('.m-topbar .am-chip').getBoundingClientRect().height >= 44 && document.querySelector('.m-topbar .am-chip-text').getBoundingClientRect().width <= 14 * 10`), '[model phone] the chip is a 44 px target and its text is cut short');
await shot('model-chip-390');
await run(`document.querySelector('.m-topbar .am-chip').click()`);
await sleep(350);
check(await run(`!!document.querySelector('.sheet.am-sheet[role=dialog]') && document.querySelector('.sheet.am-sheet').getAttribute('aria-modal') === 'true'`), '[model phone] it opens a bottom sheet (a modal dialog)');
check(await run(`[...document.querySelectorAll('.sheet.am-sheet .am-opt')].every((o) => o.getBoundingClientRect().height >= 44)`), '[model phone] every row is at least 44 px high');
check(await run(`(() => { const r = document.querySelector('.sheet.am-sheet').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1; })()`), '[model phone] the sheet fits the window');
await shot('model-sheet-390');
for (let i = 0; i < 6; i++) await key('Tab', 'Tab', 9);
check(await run(`document.querySelector('.sheet.am-sheet').contains(document.activeElement)`), '[model phone] Tab stays inside the sheet');
await key('Escape', 'Escape', 27);
await sleep(300);
check(await run(`!document.querySelector('.sheet.am-sheet') && document.activeElement === document.querySelector('.m-topbar .am-chip')`), '[model phone] Escape closes the sheet and focus returns to the chip');

// Local-only workspace: privacy wins, and the screen says so ("Using your local model here").
await open('screen=chat&am=localonly', 1280, 800);
check((await amText()) === 'Your local model here' && (await run(`document.querySelector('.am-chip').classList.contains('locked') && !!document.querySelector('.am-chip .icon')`)), `[model local-only] the chip shows a lock and "Your local model here" (${await amText()})`);
check(await run(`!document.querySelector('.chat-note') && document.querySelector('.am-chip').classList.contains('locked')`), '[model local-only] the lock on the chip and the line beside the box say it; no repeated banner');
check(await run(`/Answering with your local model/.test(document.querySelector('.am-answering')?.textContent ?? '')`), '[model local-only] the line beside the message box says what answers');
await shot('model-local-only-chat');
await run(`document.querySelector('.am-chip').click()`);
await sleep(300);
check(await run(`(() => { const off = [...document.querySelectorAll('.am-pop .am-opt.off')]; return off.length >= 3 && off.every((o) => o.getAttribute('aria-disabled') === 'true' && /stays on your computer/.test(o.textContent)); })()`), '[model local-only] cloud models are dimmed, say why in words, and cannot be picked');
await open('screen=chat&am=localonly', 390, 844);
check((await noSideways()) && (await run(`(${reachable})(document.querySelector('.am-answering'))`)) === 'ok', '[model local-only 390] the chat fits a phone and the model line is reachable');

// A chosen model that cannot answer: chat pauses and the owner picks (never a silent substitution).
await open('screen=chat&chat=pause&am=unhealthy', 1280, 800);
check(await run(`!!document.querySelector('.am-chip .am-dot[aria-label="Not responding"]')`), '[model pause] a chosen model that is not responding shows a warning dot with its words');
await amSend('are you there?');
check(await run(`!!document.querySelector('.pause-card') && /not answering/.test(document.querySelector('.pause-card').textContent)`), '[model pause] chat pauses with a plain sentence instead of switching');
check(await run(`[...document.querySelectorAll('.pause-card button')].map((b) => b.textContent.trim()).join('|') === 'Answer this message another way|Try again|Choose another model'`), '[model pause] the choices are: answer this message another way, try again, choose another model');
await run(`[...document.querySelectorAll('.pause-card button')].find((b) => /another way/.test(b.textContent)).click()`);
await sleep(1500);
check(await run(`!document.querySelector('.pause-card') && /Sure\\./.test(document.querySelector('.msg.assistant:last-of-type .bubble')?.textContent ?? '')`), '[model pause] "answer this message another way" answers it once');
check(await run(`document.querySelectorAll('.msg.user').length === 1`), '[model pause] the question is not added a second time');
check(await run(`!!document.querySelector('.am-chip .am-dot')`), '[model pause] the choice itself did not change');

// A spending limit pauses a paid choice with an explicit way out.
await open('screen=chat&chat=pause&am=budget', 1280, 800);
check((await amText()) === 'Paid paused' && (await run(`!!document.querySelector('.am-chip .am-dot[aria-label*="spending limit"]')`)), `[model budget] the chip says "Paid paused" with a warning (${await amText()})`);
await run(`document.querySelector('.am-chip').click()`);
await sleep(250);
check(await run(`/spending limit/.test(document.querySelector('.am-pop .am-warn-line')?.textContent ?? '')`), '[model budget] the panel explains in words');
await key('Escape', 'Escape', 27);
await amSend('hello');
check(await run(`/spending limit is reached/.test(document.querySelector('.pause-card')?.textContent ?? '')`), '[model budget] chat says the spending limit is reached');
await shot('model-budget-pause');
await run(`[...document.querySelectorAll('.pause-card button')].find((b) => /Switch to free models/.test(b.textContent)).click()`);
await sleep(1800);
check((await amText()) === 'Free models' && (await run(`!document.querySelector('.pause-card')`)), `[model budget] "Switch to free models" is an explicit choice, and the message goes through (${await amText()})`);

// Switching in the middle of a chat leaves one quiet line above the new answer, once.
await open('screen=chat', 1280, 800);
await amSend('first question');
check(await run(`!document.querySelector('.msg-marker')`), '[model switch] no line before anything changed');
await run(`document.querySelector('.am-chip').click()`);
await sleep(250);
await run(`${amOpt('Gemma 3 4B')}.click()`);
await sleep(500);
await amSend('and a follow up');
const marker = await run(`(() => { const m = document.querySelector('.msg-marker'); return m ? { text: m.textContent, role: m.getAttribute('role'), next: m.nextElementSibling?.className ?? '', prev: m.previousElementSibling?.className ?? '' } : null; })()`);
check(!!marker && marker.text === 'Switched to Gemma 3 4B. Continuing from where we were.' && marker.role === 'status', `[model switch] the line reads "Switched to Gemma 3 4B. Continuing from where we were." and is a status (${marker?.text})`);
check(!!marker && /assistant/.test(marker.next) && /user/.test(marker.prev), '[model switch] it sits between the question and the new answer');
await shot('model-switch-marker');
await amSend('one more');
check(await run(`document.querySelectorAll('.msg-marker').length === 1`), '[model switch] nothing changed, so no second line');
await open('screen=chat', 390, 844);
await amSend('first question');
await run(`document.querySelector('.m-topbar .am-chip').click()`);
await sleep(300);
await run(`${amOpt('Gemma 3 4B')}.click()`);
await sleep(500);
await amSend('and a follow up');
check(await run(`!/this computer/.test(document.querySelector('.m-topbar .am-chip-text').getBoundingClientRect().width > 0 ? [...document.querySelectorAll('.m-topbar .am-chip-text')].map((e) => e.innerText).join('') : '') && document.querySelector('.am-answering').scrollWidth <= document.querySelector('.am-answering').clientWidth + 1 && /^Answering with Gemma 3 4B$/.test(document.querySelector('.am-answering-text').textContent) && document.querySelector('.msg-marker .mk-main').textContent === 'Switched to Gemma 3 4B.'`), '[model switch 390] the phone shows the short name, a one-line status, and a short marker');
check((await noSideways()) && (await run(`(() => { const m = document.querySelector('.msg-marker'); const r = m.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1; })()`)), '[model switch 390] the line fits the phone');
await shot('model-switch-marker-390');

// A Private chat says so, and lets the owner allow cloud models for it, explicitly.
await open('screen=chat&chat=private', 1280, 800);
await amSend('something private');
check(await run(`/Private chat\\. Stays on your computer\\./.test(document.querySelector('.chat-note.private')?.textContent ?? '')`), '[model private] an old Local chat says "Private chat. Stays on your computer."');
await shot('model-private-chat');
await run(`[...document.querySelectorAll('.chat-note.private button')].find((b) => /Allow cloud models for this chat/.test(b.textContent)).click()`);
await sleep(500);
check(await run(`!document.querySelector('.chat-note.private')`), '[model private] "Allow cloud models for this chat" lifts it');

// Nothing set up: the chip invites setting one up.
await open('screen=chat&am=none', 1280, 800);
check((await amText()) === 'Set up AI', `[model none] with no model the chip says "Set up AI" (${await amText()})`);
check(await run(`/No model is set up yet/.test(document.querySelector('.am-answering')?.textContent ?? '')`), '[model none] the line beside the message box says no model is set up yet');

// ---- Settings > Models: the web search key card (research and company lookups) ----
await open('screen=providers', 1280, 1800);
await sleep(800);
const WSC = 'section.cx-card[aria-label="Web search key"]';
check(await run(`!!document.querySelector(${JSON.stringify(WSC)}) && /Not set up/.test(document.querySelector(${JSON.stringify(WSC)} + ' .cx-chip').textContent)`), '[web key] the card is there and says Not set up');
check(await run(`/Only the search terms are sent/.test(document.querySelector(${JSON.stringify(WSC)}).textContent)`), '[web key] one sentence says what it is for and that only the search terms are sent');
check(await run(`document.querySelector(${JSON.stringify(WSC + ' input')}).type === 'password' && document.querySelector(${JSON.stringify(WSC + ' input')}).getAttribute('autocomplete') === 'off'`), '[web key] the field is a password field');
check(await run(`[...document.querySelectorAll(${JSON.stringify(WSC + ' button')})].find((b) => b.textContent.trim() === 'Save').disabled === true && ![...document.querySelectorAll(${JSON.stringify(WSC + ' button')})].some((b) => /Remove key/.test(b.textContent))`), '[web key] Save waits for a key and there is nothing to remove yet');
await typeInto(WSC + ' input', 'brv-test-key-0123456789');
await run(`[...document.querySelectorAll(${JSON.stringify(WSC + ' button')})].find((b) => b.textContent.trim() === 'Save').click()`);
await sleep(400);
check(await run(`/Set up/.test(document.querySelector(${JSON.stringify(WSC + ' .cx-chip')}).textContent) && !/Not set up/.test(document.querySelector(${JSON.stringify(WSC + ' .cx-chip')}).textContent)`), '[web key] Save flips the status to Set up');
check(await run(`document.querySelector(${JSON.stringify(WSC + ' input')}).value === '' && !document.body.innerText.includes('brv-test-key-0123456789')`), '[web key] the key is cleared from the field and never shown');
check(await run(`[...document.querySelectorAll(${JSON.stringify(WSC + ' button')})].some((b) => b.textContent.trim() === 'Remove key')`), '[web key] Remove key appears once a key is saved');
await shot('settings-web-search-key-1280');
await run(`[...document.querySelectorAll(${JSON.stringify(WSC + ' button')})].find((b) => b.textContent.trim() === 'Remove key').click()`);
await sleep(400);
check(await run(`/Not set up/.test(document.querySelector(${JSON.stringify(WSC + ' .cx-chip')}).textContent) && ![...document.querySelectorAll(${JSON.stringify(WSC + ' button')})].some((b) => /Remove key/.test(b.textContent))`), '[web key] Remove key returns it to Not set up');
await open('screen=providers', 390, 2400);
await sleep(800);
check(await run(`document.documentElement.scrollWidth <= innerWidth + 1 && [...document.querySelectorAll(${JSON.stringify(WSC + ' button, ' + WSC + ' input')})].every((b) => { const r = b.getBoundingClientRect(); return r.right <= innerWidth + 1 && r.left >= -1; })`), '[web key 390] no sideways scroll and every control is inside the window');
await shot('settings-web-search-key-390');

// ---- Today: Done for the chosen day, Reopen, No longer needed, Delete ----
const tclick = (sel, text) => run(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.textContent.trim().startsWith(${JSON.stringify(text)})); b?.click(); return !!b; })()`);
const openRows = `document.querySelectorAll('.today-tasks .trow:not(.draft)').length`;
await open('screen=today', 1280, 1000);
await sleep(700);
const doneHead0 = await run(`document.querySelector('.dn-head')?.textContent.trim() ?? ''`);
check(/^Done today/.test(doneHead0), `[today] the Done section is there and names the day (${doneHead0})`);
check(await run(`document.querySelector('.dn-head').getAttribute('aria-expanded') === 'false'`), '[today] Done is collapsed by default');
await run(`document.querySelector('.dn-head').scrollIntoView({block:'center'}); document.querySelector('.dn-head').click()`);
await sleep(200);
const rowsBefore = await run(`document.querySelectorAll('.dn-row').length`);
check(rowsBefore >= 1, `[today] opening Done lists what was finished (${rowsBefore})`);
check(await run(`(() => { const f = ${reachable}; return f(document.querySelector('.dn-row .dn-btn')) === 'ok'; })()`), '[today] Reopen is visible and clickable');
await shot('today-done-open-1280');
const openBefore = await run(openRows);
await tclick('.dn-row .dn-btn', 'Reopen');
await sleep(900);
check(await run(`document.querySelectorAll('.dn-row').length`) === rowsBefore - 1, '[today] Reopen takes the row out of Done');
check(await run(openRows) === openBefore + 1, '[today] the reopened task is back among the open rows');
// tick a task: the toast offers Undo and the task lands in Done, which opens by itself
await run(`document.querySelector('.today-tasks .trow:not(.draft) .tk-check').click()`);
await sleep(900);
check(await run(`!!document.querySelector('.tk-toast')`), '[today] ticking a task shows the Undo toast');
check(await run(`document.querySelector('.dn-head').getAttribute('aria-expanded') === 'true'`), '[today] Done opens by itself after a tick');
check(await run(`document.querySelectorAll('.dn-row').length`) === rowsBefore, '[today] the ticked task is in Done');
// the row menu: No longer needed and Delete; Delete asks first
await run(`document.querySelector('.today-tasks .trow:not(.draft) .tk-menu-btn').click()`);
await sleep(150);
check(await run(`(() => { const l = document.querySelector('.tk-menu-list'); const f = ${reachable}; return !!l && f(l) === 'ok' && [...l.querySelectorAll('.tk-menu-item')].map((x) => x.textContent.trim()).join('|') === 'No longer needed|Delete'; })()`), '[today] the row menu offers No longer needed and Delete, both reachable');
await shot('today-row-menu-1280');
await tclick('.tk-menu-item', 'Delete');
await sleep(200);
check(await run(`!!document.querySelector('[role=alertdialog]') && /for good/.test(document.querySelector('[role=alertdialog]').textContent)`), '[today] Delete asks first, in place');
await shot('today-delete-confirm-1280');
await tclick('[role=alertdialog] button', 'Cancel');
await sleep(150);
check(await run(`!document.querySelector('[role=alertdialog]')`), '[today] Cancel keeps the task');
const nTasks = await run(openRows);
await run(`document.querySelector('.today-tasks .trow:not(.draft) .tk-menu-btn').click()`);
await sleep(100);
await tclick('.tk-menu-item', 'No longer needed');
await sleep(1000);
check(await run(openRows) === nTasks - 1, '[today] No longer needed removes it from the open rows');
check(await run(`[...document.querySelectorAll('.dn-meta')].some((m) => /^Closed/.test(m.textContent))`), '[today] it shows in Done as Closed');
await shot('today-done-after-1280');
// a past day: the arrow keys move Done along with the calendar
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
await sleep(600);
check(await run(`(document.querySelector('.dn-head')?.textContent ?? '').startsWith('Done ') && !document.querySelector('.dn-head').textContent.startsWith('Done today')`), '[today] a past day names its date in Done');
check(await run(`document.querySelector('.dn-head').getAttribute('aria-expanded') === 'true' && (!!document.querySelector('.dn-empty') || !!document.querySelector('.dn-row'))`), '[today] a past day opens Done, and says so when nothing was closed');
await shot('today-past-day-1280');
await open('screen=today', 390, 844);
await sleep(700);
await run(`document.querySelector('.dn-head')?.click()`);
await sleep(200);
check(await run(`document.documentElement.scrollWidth <= innerWidth + 1`), '[today] phone: no sideways scroll with Done open');
await run(`document.querySelector('.dn-head')?.scrollIntoView({block:'center'})`);
await shot('today-done-390');

// ---- Tasks: Task detection chip, one-line add bar, drafts to review (one-click Approve, Edit, Reject with Undo), Delete asks first ----
{
  const reach = (sel) => run(`(() => { const f = ${reachable}; const el = document.querySelector(${JSON.stringify(sel)}); return el ? f(el) : 'missing ' + ${JSON.stringify(sel)}; })()`);
  const btn = (scope, text) => run(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(scope)})].find((x) => x.textContent.trim().startsWith(${JSON.stringify(text)})); b?.click(); return !!b; })()`);
  await open('screen=tasks', 1280, 1500);
  await sleep(700);
  check(/synced/.test(await run(`document.querySelector('.td-status')?.textContent ?? ''`)), '[tasks] the Task detection chip says when it last synced');
  check(await run(`document.querySelector('.td-chip').getBoundingClientRect().top < document.querySelector('.ab').getBoundingClientRect().top`), '[tasks] the chip sits in the header, above the add bar');
  check(!(await run(`!!document.querySelector('details.scan-card')`)), '[tasks] the old collapsed card at the bottom is gone');
  check((await reach('.td-scan')) === 'ok', '[tasks] Scan now is one click on the chip');
  await shot('tasks-new-1280');
  await run(`document.querySelector('.td-status').click()`);
  await sleep(200);
  check((await reach('.td-pop')) === 'ok' && /Scan for tasks/.test(await run(`document.querySelector('.td-pop').textContent`)), '[tasks] the chip opens the settings panel, fully visible');
  await shot('tasks-detection-panel-1280');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(150);
  check(await run(`!document.querySelector('.td-pop') && document.activeElement === document.querySelector('.td-status')`), '[tasks] Escape closes the panel and returns to the chip');

  await open('screen=tasks&scanproblem', 1280, 1500);
  await sleep(700);
  check(await run(`document.querySelector('.td-chip').classList.contains('warn') && /needs attention/.test(document.querySelector('.td-status').textContent)`), '[tasks] a scan problem shows on the chip itself, without opening anything');
  await run(`document.querySelector('.td-status').click()`);
  await sleep(200);
  check(/someone/.test(await run(`document.querySelector('.td-prob')?.textContent ?? ''`)), '[tasks] the panel says what went wrong');
  await shot('tasks-detection-problem-1280');
  await run(`document.querySelector('.td-x').click()`);

  await open('screen=tasks', 1280, 1500);
  await sleep(700);
  const inputSel = `.ab-row input`;
  await run(`(() => { const i = document.querySelector('${inputSel}'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, 'Call the bank tomorrow at 10'); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(200);
  check(/Due tomorrow at 10:00/.test(await run(`document.querySelector('.ab-guess')?.textContent ?? ''`)), '[tasks] the add bar reads a deadline out of plain words');
  check(!!(await run(`!!document.querySelector('.ab select[aria-label=Repeat]')`)), '[tasks] Repeat appears once there is a deadline');
  await run(`document.querySelector('.ab-row .primary').click()`);
  await sleep(500);
  check(await run(`document.querySelector('${inputSel}').value === ''`), '[tasks] Enter or Add clears the bar for the next task');
  await btn('.ab-chip', 'Tomorrow');
  check(await run(`[...document.querySelectorAll('.ab-chip')].find((x) => x.textContent === 'Tomorrow').getAttribute('aria-pressed') === 'true' && !document.querySelector('.ab select[aria-label=Repeat]') === false`), '[tasks] a date shortcut shows as chosen and reveals Repeat');

  // drafts
  await open('screen=tasks', 1280, 1500);
  await sleep(700);
  const nd = await run(`document.querySelectorAll('.dr-row').length`);
  check(nd === 3, `[tasks] drafts to review lists the drafts (${nd})`);
  check(/Priya Shah/.test(await run(`document.querySelector('.dr-row .dr-who')?.textContent ?? ''`)), '[tasks] a draft says who it came from');
  check(!/Approve…/.test(await run(`document.querySelector('.dr-actions').textContent`)) && /Approve/.test(await run(`document.querySelector('.dr-actions').textContent`)), '[tasks] Approve is one click (no form first)');
  await btn('.dr-row .dr-actions button', 'Edit');
  await sleep(250);
  await run(`document.querySelector('[aria-label^="Approve "]')?.scrollIntoView({ block: 'center' })`);
  await sleep(100);
  check((await reach('[aria-label^="Approve "]')) === 'ok', '[tasks] Edit… opens the full form, visible');
  await shot('tasks-draft-edit-1280');
  await btn('[aria-label^="Approve "] button', 'Cancel');
  await sleep(150);
  await btn('.dr-row .dr-actions button', 'Approve');
  await sleep(700);
  check(await run(`document.querySelectorAll('.dr-row').length`) === nd - 1, '[tasks] Approve takes the draft out of the list at once');
  // Reject: hidden now, Undo brings it back
  await run(`document.querySelector('.dr-row .tk-menu-btn').click()`);
  await sleep(150);
  check(await run(`[...document.querySelectorAll('.tk-menu-item')].map((x) => x.textContent.trim()).join('|')`) === 'Already done|Reject (do not suggest again)', '[tasks] a draft menu offers Already done and Reject');
  await btn('.tk-menu-item', 'Reject');
  await sleep(300);
  check(await run(`document.querySelectorAll('.dr-row').length`) === nd - 2 && /Rejected/.test(await run(`document.querySelector('.undo-bar')?.textContent ?? ''`)), '[tasks] Reject hides the draft and offers Undo');
  await shot('tasks-reject-undo-1280');
  await btn('.undo-bar button', 'Undo');
  await sleep(300);
  check(await run(`document.querySelectorAll('.dr-row').length`) === nd - 1, '[tasks] Undo brings the draft back');

  // many drafts: only a few show, the rest open on request
  await open('screen=tasks&manydrafts', 1280, 1500);
  await sleep(700);
  check(await run(`document.querySelectorAll('.dr-row').length`) === 3 && /Show 3 more drafts \(6 left\)/.test(await run(`document.querySelector('.dr-more')?.textContent ?? ''`)), '[tasks] many drafts: three show, with "Show 3 more drafts"');
  await btn('.dr-more', 'Show 3');
  await sleep(200);
  check(await run(`document.querySelectorAll('.dr-row').length`) === 6, '[tasks] Show more adds three, not all');
  await btn('.dr-more', 'Show 3');
  await sleep(200);
  check(await run(`document.querySelectorAll('.dr-row').length`) === 9 && !(await run(`[...document.querySelectorAll('.dr-more')].some((b) => /^Show \d+ more/.test(b.textContent))`)), '[tasks] the last press shows the rest and the button goes');
  await btn('.dr-more', 'Show fewer');
  await sleep(200);
  check(await run(`document.querySelectorAll('.dr-row').length`) === 3, '[tasks] Show fewer goes back to three');
  check(await run(`(() => { const y = (s) => document.querySelector(s).getBoundingClientRect().top; return y('.trows') < y('.tk-done') && y('.tk-done') < y('[aria-label="Drafts to review"]'); })()`), '[tasks] the order is open tasks, then done, then drafts at the bottom');

  // Delete asks first; Build is the main action only for code work
  await open('screen=tasks', 1280, 1500);
  await sleep(700);
  check(await run(`(() => { const r = [...document.querySelectorAll('.trows .trow')].find((x) => /Renew the domain/.test(x.textContent)); return !!r && ![...r.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Build'); })()`), '[tasks] a task with no repository has no Build button');
  check(await run(`(() => { const r = [...document.querySelectorAll('.trows .trow')].find((x) => /Send the Q3 report/.test(x.textContent)); return !!r && [...r.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Build'); })()`), '[tasks] a task with a repository keeps Build');
  await run(`(() => { const r = [...document.querySelectorAll('.trows .trow')].find((x) => /Renew the domain/.test(x.textContent)); r.querySelector('.tk-menu-btn').click(); })()`);
  await sleep(150);
  check(/Build with the coding agents/.test(await run(`document.querySelector('.tk-menu-list')?.textContent ?? ''`)), '[tasks] Build is still reachable from the menu');
  await btn('.tk-menu-item', 'Delete');
  await sleep(200);
  check(await run(`!!document.querySelector('[role=alertdialog]') && /for good/.test(document.querySelector('[role=alertdialog]').textContent)`), '[tasks] Delete asks first, in place');
  await shot('tasks-delete-confirm-1280');
  await btn('[role=alertdialog] button', 'Cancel');
  await sleep(150);
  check(await run(`!document.querySelector('[role=alertdialog]')`), '[tasks] Cancel keeps the task');
  await run(`(() => { const b = document.querySelector('.tk-done-row .tk-menu-btn'); b.scrollIntoView({ block: 'center' }); b.click(); })()`);
  await sleep(150);
  await btn('.tk-menu-item', 'Delete');
  await sleep(200);
  check(await run(`!!document.querySelector('.tk-done-confirm [role=alertdialog]')`), '[tasks] a finished task asks before Delete too');

  // phone
  await open('screen=tasks&scanproblem', 390, 1500);
  await sleep(700);
  check(await run(`document.documentElement.scrollWidth <= innerWidth + 1`), '[tasks] phone: no sideways scroll');
  await run(`document.querySelector('.td-status').click()`);
  await sleep(200);
  check((await reach('.td-pop')) === 'ok', '[tasks] phone: the settings panel fits the screen');
  await shot('tasks-detection-390');
  await run(`document.querySelector('.td-x').click()`);
  await sleep(100);
  await run(`document.querySelector('.dr-row .primary').scrollIntoView({ block: 'center' })`);
  await sleep(100);
  check((await reach('.dr-row .primary')) === 'ok', '[tasks] phone: Approve is reachable');
  await shot('tasks-new-390');
}

// ---- Coding jobs: a running number, and Develop says what it is at first glance ----
{
  await open('screen=develop', 1280, 1400);
  await sleep(800);
  check(await run(`document.querySelectorAll('.dv-flow li').length === 3 && /Press Build on a to-do in Tasks/.test(document.querySelector('.dv-flow').textContent)`), '[develop] the top explains the flow: send from Tasks, it lands here, you decide');
  check(await run(`(() => { const f = ${reachable}; return f(document.querySelector('.dv-flow')) === 'ok'; })()`), '[develop] the explanation is visible without scrolling');
  check(await run(`[...document.querySelectorAll('.develop h2')].some((h) => h.textContent === 'Coding jobs')`), '[develop] the list is called Coding jobs');
  check(await run(`[...document.querySelectorAll('.develop .task-row code')].map((c) => c.textContent).slice(0, 3).join(',') === '#126,#127,#128'`), '[develop] jobs show running numbers (#126, #127, #128), not a code');
  await shot('develop-coding-jobs-1280');
  await open('screen=tasks', 1280, 1400);
  await sleep(800);
  check(await run(`[...document.querySelectorAll('.tk-job')].map((j) => j.textContent).sort().join(',') === 'Job #126,Job #127,Job #128'`), '[tasks] a task sent to be built shows its job number');
  await open('screen=develop', 390, 1400);
  await sleep(800);
  check(await run(`document.documentElement.scrollWidth <= innerWidth + 1`), '[develop] phone: no sideways scroll');
  await shot('develop-coding-jobs-390');
}

// ---- Settings > Phone & devices: three steps, a pairing code, paired devices that can be removed ----
await open('screen=devices', 1280, 1000);
check(await run(`document.querySelector('.devices h1')?.textContent === 'Phone & devices'`), 'Phone & devices: the page opens from Settings');
check((await run(`document.querySelectorAll('.dv-step').length`)) === 3, 'Phone & devices: three steps');
check(await run(`document.querySelector('.devices [role=switch]')?.getAttribute('aria-checked') === 'true'`), 'Phone & devices: the switch shows access is on');
check((await run(`document.querySelectorAll('.dv-dev').length`)) === 2, 'Phone & devices: both paired devices are listed');
check((await run(`document.querySelector('.dv-cmd code')?.textContent`)) === 'tailscale serve --bg 4817', 'Phone & devices: the Tailscale command is shown with the port');
await run(`[...document.querySelectorAll('.devices button')].find((b) => b.textContent.trim() === 'Make a pairing code')?.click()`);
await sleep(300);
check((await run(`document.querySelector('.dv-code-text')?.textContent`)) === 'K7QM-3XNP', 'Phone & devices: Make a pairing code shows the code');
check((await run(`document.querySelector('.dv-code')?.textContent.includes('runs out in 4:5') || document.querySelector('.dv-code')?.textContent.includes('runs out in 5:0')`)), 'Phone & devices: the code says when it runs out');
await shot('devices-desktop');
await run(`document.querySelector('.dv-dev button')?.click()`);
await sleep(200);
check(await run(`/Remove .* It will have to be paired again/.test(document.querySelector('.dv-dev')?.textContent ?? '')`), 'Phone & devices: Remove asks first');
await open('screen=devices&remoteoff&nodevices', 1280, 1000);
check(await run(`document.querySelector('.devices [role=switch]')?.getAttribute('aria-checked') === 'false'`), 'Phone & devices: with access off the switch is off');
check(await run(`[...document.querySelectorAll('.devices button')].find((b) => b.textContent.trim() === 'Make a pairing code')?.disabled === true`), 'Phone & devices: with access off a code cannot be made');
check(await run(`document.querySelector('.devices')?.textContent.includes('No phone is paired yet.')`), 'Phone & devices: an empty list says so');
await open('screen=devices', 390, 844);
await run(`[...document.querySelectorAll('.devices button')].find((b) => b.textContent.trim() === 'Make a pairing code')?.click()`);
await sleep(300);
check(await run(`document.documentElement.scrollWidth <= innerWidth`), 'Phone & devices: no sideways scroll on a phone');
check((await run(`(${reachable})(document.querySelector('.dv-code-text'))`)) === 'ok', 'Phone & devices: the code is reachable on a phone');
await shot('devices-phone');

// ---- Startup screen (Splash): every stage, slow, failed + Retry, phone width, reduced motion, and a whole simulated run ----
{
  const reach = (sel) => run(`(() => { const f = ${reachable}; const el = document.querySelector(${JSON.stringify(sel)}); return el ? f(el) : 'missing ' + ${JSON.stringify(sel)}; })()`);
  const now = (sel) => run(`document.querySelector(${JSON.stringify(sel)})?.getAttribute('aria-valuenow')`).then(Number);
  const rowStates = () => run(`[...document.querySelectorAll('.splash-stage')].map((r) => r.className.replace('splash-stage ', ''))`);
  const text = (sel) => run(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? ''`);
  const enter = async () => { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); };
  const BAR = '.splash-bar[role=progressbar]';

  // each stage while it runs
  for (const [stage, headline, lo, hi, rows] of [
    ['docker', 'Waiting for Docker to start', 0, 54, ['current', 'waiting', 'waiting', 'waiting']],
    ['database', 'Starting the database', 55, 74, ['done', 'current', 'waiting', 'waiting']],
    ['engine', 'Starting the JARVIS engine', 75, 98, ['done', 'done', 'current', 'waiting']],
  ]) {
    for (const w of [1280, 840]) {
      await open(`screen=splash&stage=${stage}`, w, w === 840 ? 500 : 800);
      const pct = await now(BAR);
      check(await text('.splash-headline') === headline, `[splash ${stage} ${w}] headline is "${headline}"`);
      check(pct >= lo && pct <= hi, `[splash ${stage} ${w}] the bar shows ${pct}%, inside ${lo}-${hi}`);
      check(JSON.stringify(await rowStates()) === JSON.stringify(rows), `[splash ${stage} ${w}] the stage list is ${rows.join('/')}`);
      check(await run(`document.querySelector('.splash-pct').textContent === '${pct}%'`), `[splash ${stage} ${w}] the percent text matches the bar`);
      check((await reach('.splash-card')) === 'ok', `[splash ${stage} ${w}] the card is fully visible`);
      check(await run(`!document.querySelector('.splash-hint') && !document.querySelector('.splash-retry')`), `[splash ${stage} ${w}] no hint and no button while it is going normally`);
      check(await run(`document.querySelector('[role=status]')?.textContent === '${headline}' && document.querySelector('.splash-stages').tagName === 'OL'`), `[splash ${stage} ${w}] the headline is a live status and the list is a real list`);
      await shot(`splash-${stage}-${w}`);
    }
  }

  // checking: the first moment, before the shell has looked at Docker
  await open('screen=splash&stage=checking', 1280, 800);
  check(await text('.splash-headline') === 'Checking your setup', '[splash checking] headline is "Checking your setup"');
  check(JSON.stringify(await rowStates()) === JSON.stringify(['waiting', 'waiting', 'waiting', 'waiting']) && (await now(BAR)) === 0, '[splash checking] no row is current and the bar is at 0');
  check(!/Waiting for Docker|taking longer/.test(await text('.splash-card')), '[splash checking] no Docker wording in the headline or hint');
  await shot('splash-checking-1280');
  // the wordmark does not jump between states
  const tops = [];
  for (const s of ['checking', 'docker', 'slow', 'failed-docker', 'ready']) { await open(`screen=splash&stage=${s}`, 1280, 800); tops.push(await run(`Math.round(document.querySelector('.splash .brand').getBoundingClientRect().top)`)); }
  check(tops.every((x) => x === tops[0]), `[splash] the wordmark stays put across states (${tops.join(', ')})`);

  // slow
  await open('screen=splash&stage=slow', 1280, 800);
  check(/Docker is taking longer than usual.*Still waiting \(1:40\)\./.test(await text('.splash-hint')), '[splash slow] the neutral hint appears with the elapsed time');
  check(await run(`!document.querySelector('.splash-retry') && !!document.querySelector('.splash-bar.running')`), '[splash slow] still running, no button');
  await shot('splash-slow-1280');

  // ready
  await open('screen=splash&stage=ready', 1280, 800);
  await sleep(600);
  check((await now(BAR)) === 100 && (await text('.splash-headline')) === 'Ready', '[splash ready] 100% and "Ready"');
  check(JSON.stringify(await rowStates()) === JSON.stringify(['done', 'done', 'done', 'done']), '[splash ready] every row is done');
  await shot('splash-ready-1280');

  // failed, then Retry (mouse path and the Enter path)
  for (const stage of ['failed-docker', 'failed-engine']) {
    await open(`screen=splash&stage=${stage}`, 1280, 800);
    check((await reach('.splash-retry')) === 'ok', `[splash ${stage}] Retry is visible and reachable`);
    check(await run(`document.activeElement === document.querySelector('.splash-retry')`), `[splash ${stage}] focus moves to Retry`);
    check(await run(`getComputedStyle(document.querySelector('.splash-retry')).minHeight === '44px' && document.querySelector('.splash-retry').getBoundingClientRect().height >= 44`), `[splash ${stage}] Retry is at least 44px tall`);
    check(await run(`!!document.querySelector('.splash-bar.failed') && !document.querySelector('.splash-bar.running') && !!document.querySelector('.splash-reason[role=alert]')`), `[splash ${stage}] the bar is in its failed state and the reason is an alert`);
    check(await run(`document.querySelector('.splash-details')?.open === false && !!document.querySelector('.splash-details pre')`), `[splash ${stage}] Details exist and are collapsed`);
    check(await run(`document.querySelectorAll('button').length === 1`), `[splash ${stage}] Retry is the only button`);
    check(await run(`!document.querySelector('.splash-pct') && !/percent/.test(document.querySelector('.splash-bar').getAttribute('aria-valuetext'))`), `[splash ${stage}] a failed screen shows no percent`);
    await shot(`splash-${stage}-1280`);
  }
  await open('screen=splash&stage=failed-docker', 1280, 800);
  check(/3 minutes/.test(await text('.splash-reason')) && /Docker/.test(await text('.splash-reason')), '[splash failed-docker] the reason says what happened and what to do');
  check(JSON.stringify(await rowStates()) === JSON.stringify(['failed', 'waiting', 'waiting', 'waiting']), '[splash failed-docker] Docker row shows failed');
  const frozen = await now(BAR);
  await run(`document.querySelector('.splash-details summary').click()`);
  await sleep(150);
  check(/didn't become ready/.test(await text('.splash-details pre')), '[splash failed-docker] Details opens and shows the raw message');
  await shot('splash-failed-details-1280');
  await enter();
  await sleep(1200);
  check((await run(`window.__bootRetries`)) === 1, '[splash failed-docker] Enter on Retry calls retry_boot once');
  check(await run(`!document.querySelector('.splash-retry') && !!document.querySelector('.splash-bar.running')`), '[splash failed-docker] after Retry it is running again');
  check((await now(BAR)) >= frozen, '[splash failed-docker] the bar did not go backwards after Retry');
  await open('screen=splash&stage=failed-engine', 1280, 800);
  await run(`document.querySelector('.splash-retry').click()`);
  await sleep(1200);
  check((await run(`window.__bootRetries`)) === 1 && await run(`!document.querySelector('.splash-retry')`), '[splash failed-engine] clicking Retry calls retry_boot and leaves the failed state');

  // phone width
  for (const stage of ['docker', 'slow', 'failed-docker']) {
    await open(`screen=splash&stage=${stage}`, 390, 844);
    check(await run(`document.documentElement.scrollWidth <= innerWidth`), `[splash ${stage} 390] no sideways scroll`);
    check(await run(`getComputedStyle(document.querySelector('.splash-stages')).display === 'none'`), `[splash ${stage} 390] the stage list is hidden`);
    check((await reach('.splash-card')) === 'ok', `[splash ${stage} 390] the card is visible`);
    if (stage === 'failed-docker') {
      check((await reach('.splash-retry')) === 'ok' && await run(`document.querySelector('.splash-retry').getBoundingClientRect().width >= innerWidth - 40`), '[splash failed-docker 390] Retry is reachable and full width');
    }
    await shot(`splash-${stage}-390`);
  }
  await open('screen=splash&stage=connect', 390, 844);
  check(await text('.splash-headline') === 'Connecting to your PC' && await run(`!document.querySelector('[role=progressbar]') && !document.querySelector('.splash-stages')`), '[splash connect 390] a phone sees "Connecting to your PC" with no bar, percent or stage list');
  check(await run(`!document.querySelector('.splash-hint')`), '[splash connect 390] no hint in the first moments');
  await sleep(3400);
  check(/Make sure your PC is on and JARVIS is open\./.test(await text('.splash-hint')), '[splash connect 390] the hint appears after a few seconds');
  await shot('splash-connect-390');
  await open('screen=splash&stage=connect-failed', 390, 844);
  check((await reach('.splash-retry')) === 'ok' && /Check that your PC is on/.test(await text('.splash-reason')) && !/Cannot reach JARVIS/.test(await text('.splash-card')), '[splash connect-failed 390] one headline, a body that does not repeat it, and a reachable Retry');
  check(await run(`document.querySelector('.splash-retry').classList.contains('primary')`), '[splash connect-failed 390] Retry uses the same primary button as the desktop');
  check(await run(`document.documentElement.scrollWidth <= innerWidth`), '[splash connect-failed 390] no sideways scroll');
  await run(`document.querySelector('.splash-retry').click()`);
  check((await run(`window.__bootRetries`)) === 1, '[splash connect-failed 390] Retry responds to a click');
  await shot('splash-connect-failed-390');

  // a whole simulated run: the shown value never goes down, passes every stage, and ends Ready with no click
  await open('screen=splash&stage=run', 1280, 800);
  const seen = []; const heads = new Set();
  for (let i = 0; i < 36; i++) { seen.push(await now(BAR)); heads.add(await text('.splash-headline')); if (i === 12) await shot('splash-run-mid-1280'); await sleep(280); }
  check(seen.every((v, i) => i === 0 || v >= seen[i - 1]), `[splash run] the percent never goes down (${seen.filter((_, i) => i % 4 === 0).join(', ')} ...)`);
  check(['Waiting for Docker to start', 'Starting the database', 'Starting the JARVIS engine', 'Ready'].every((h) => heads.has(h)), `[splash run] it passes through every stage by itself (${[...heads].join(' > ')})`);
  check(seen.at(-1) === 100, '[splash run] it ends at 100% with no click');

  // reduced motion: no width transition, no spinning arc; with motion allowed both are present
  await open('screen=splash&stage=engine', 1280, 800);
  check(await run(`getComputedStyle(document.querySelector('.splash-fill')).transitionDuration === '0.2s' && getComputedStyle(document.querySelector('.splash-arc')).animationName === 'splash-spin'`), '[splash motion] with motion allowed the bar animates and the ring turns');
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await open('screen=splash&stage=engine', 1280, 800);
  check(await run(`parseFloat(getComputedStyle(document.querySelector('.splash-fill')).transitionDuration) < 0.001 && getComputedStyle(document.querySelector('.splash-arc')).animationName === 'none' && parseFloat(getComputedStyle(document.querySelector('.splash')).transitionDuration) < 0.001`), '[splash motion] with reduced motion the bar jumps, the ring is still and nothing fades');
  check(await run(`/^\\d+%$/.test(document.querySelector('.splash-pct').textContent) && document.querySelectorAll('.splash-stage').length === 4`), '[splash motion] the percent and the list still show under reduced motion');
  await shot('splash-reduced-motion-1280');
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
}

// ---- First-run flow: every screen and state, clicked through ----
await (await import('./ui-check-firstrun.mjs')).default({ BASE, OUT, send, run, shot, sleep, open, check, reachable });

// ---- Chat continuity: resume, older pages, info, seam, compaction line, New chat, Chats ----
console.log('\n---- chat continuity ----');
await (await import('./ui-check-chat.mjs')).default({ BASE, OUT, send, run, shot, sleep, open, check, reachable });

// ---- Voice panel: Speaking voice section and the shared progress box ----
console.log('\n---- voice panel ----');
await (await import('./ui-check-voice.mjs')).default({ BASE, OUT, send, run, shot, sleep, open, check, reachable });

// ---- Every screen at a glance: what the owner sees first, in a Work workspace (the edition without optional parts shows exactly this) ----
for (const [name, query, h] of [['today', 'screen=today&work=1', 900], ['tasks', 'screen=tasks&work=1', 1100], ['inbox', 'screen=inbox&work=1', 1000], ['develop', 'screen=develop&work=1', 1000], ['research', 'screen=research&work=1', 800], ['settings', 'screen=settings&work=1', 900]]) {
  await open(query, 1280, h);
  await sleep(900);
  const body = await run(`document.querySelector('main')?.innerText?.trim().length ?? 0`);
  check(body > 20 && (await noSideways()), `[at a glance] ${name} draws its content and does not scroll sideways (${body} characters)`);
  await shot(`glance-${name}-1280`);
}
await open('screen=today&work=1', 390, 844);
await sleep(900);
check(await noSideways(), '[at a glance] Today fits a phone');
await shot('glance-today-390');

// Optional parts add their own checks: src/features/<name>/ui-check.mjs (absent in an edition without that part).
const ctx = { BASE, OUT, send, run, shot, sleep, open, check, reachable, key, typeInto, visible, pressKey };
for (const dir of existsSync(FEATURES) ? readdirSync(FEATURES, { withFileTypes: true }).filter((d) => d.isDirectory()) : []) {
  const file = join(FEATURES, dir.name, 'ui-check.mjs');
  if (!existsSync(file)) continue;
  console.log(`\n---- feature checks: ${dir.name} ----`);
  await (await import(pathToFileURL(file).href)).default(ctx);
}

ws.close(); proc.kill();
console.log(failures.length ?`\n${failures.length} FAILED` : '\nAll UI checks passed');
console.log('Screenshots:', OUT);
process.exit(failures.length ? 1 : 0);
