/**
 * End-to-end check of phone access against a REAL API (not the preview mocks): a headless browser posing as an iPhone opens the app
 * from the API's own address, is asked to pair, pairs with a real code, uses the app, and is sent back to pairing once removed.
 *
 *   JARVIS_API_PORT=4911 JARVIS_REMOTE_PORT=4912 JARVIS_API_TOKEN=<test token> JARVIS_DATA_DIR=<empty temp folder> \
 *     JARVIS_WEB_DIR=<apps/desktop/dist> pnpm --filter @jarvis/api start      (a throwaway API; never the running app)
 *   OWNER_API=http://127.0.0.1:4911 REMOTE_URL=http://127.0.0.1:4912 OWNER_TOKEN=<test token> node apps/desktop/scripts/remote-check.mjs [outDir]
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OWNER = process.env.OWNER_API ?? 'http://127.0.0.1:4911';
const REMOTE = process.env.REMOTE_URL ?? 'http://127.0.0.1:4912';
const TOKEN = process.env.OWNER_TOKEN;
if (!TOKEN) throw new Error('Set OWNER_TOKEN to the throwaway API token.');
const OUT = process.argv[2] ?? join(process.env.TEMP ?? '.', 'remote-check');
const EDGE = process.env.BROWSER ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9334;
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const owner = async (method, path, body) => {
  const res = await fetch(OWNER + path, { method, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const t = await res.text();
  return t ? JSON.parse(t) : undefined;
};

const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(OUT, 'profile')}`, '--window-size=390,844', 'about:blank'], { stdio: 'ignore' });
let targets;
for (let i = 0; i < 40; i++) { try { targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (targets.some((t) => t.type === 'page')) break; } catch { /* not up yet */ } await sleep(250); }
const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const waiting = new Map();
ws.addEventListener('message', (m) => { const d = JSON.parse(m.data); if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); } });
const send = (method, params = {}) => new Promise((res) => { const n = ++id; waiting.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
const run = async (expression) => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.text + ' ' + (r.result.exceptionDetails.exception?.description ?? '')); return r.result?.result?.value; };
const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(OUT, `${name}.png`), Buffer.from(r.result.data, 'base64')); };
const failures = [];
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`); if (!ok) failures.push(what); };

await send('Page.enable');
await send('Network.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
const load = async () => { await send('Page.navigate', { url: REMOTE + '/' }); await sleep(2500); };
const type = async (sel, text) => { await run(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.focus(); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`); };

await owner('PUT', '/api/v1/remote', { enabled: true });
for (const d of (await owner('GET', '/api/v1/remote')).devices) await owner('DELETE', `/api/v1/remote/devices/${d.id}`);

// 1. A new phone is asked to pair
await run(`try { localStorage.clear(); } catch (e) {}`).catch(() => {});
await load();
check((await run(`document.body.innerText`)).includes('Pair this device'), 'an unpaired phone sees the pairing screen');
check(await run(`document.documentElement.scrollWidth <= innerWidth`), 'the pairing screen does not scroll sideways');
check((await run(`document.querySelector('#pair-name').value`)) === 'iPhone', 'the device name is guessed (iPhone)');
await shot('1-pair');

// 2. A wrong code is refused in plain words
await type('#pair-code', 'AAAABBBB');
await sleep(150);
await run(`document.querySelector('button[type=submit]').click()`);
await sleep(700);
check((await run(`document.querySelector('[role=alert]')?.textContent ?? ''`)).includes('wrong or has run out'), 'a wrong code says so in plain words');
await shot('2-wrong');

// 3. The right code pairs, and the app opens
const { code } = await owner('POST', '/api/v1/remote/pairing', {});
await type('#pair-code', code.toLowerCase());
await sleep(150);
check((await run(`document.querySelector('#pair-code').value`)) === code, 'the code is tidied as typed (upper case with the dash)');
await run(`document.querySelector('button[type=submit]').click()`);
await sleep(3500);
const body = await run(`document.body.innerText`);
check(!body.includes('Pair this device'), 'after pairing the pairing screen is gone');
check(await run(`!!document.querySelector('.app')`), 'the app itself opens on the phone');
check(await run(`document.documentElement.scrollWidth <= innerWidth`), 'the app does not scroll sideways on the phone');
await shot('3-app');
const devices = (await owner('GET', '/api/v1/remote')).devices;
check(devices.length === 1 && devices[0].name === 'iPhone', 'the computer lists the paired device');

// 4. It stays signed in after a reload
await load();
check(await run(`!!document.querySelector('.app')`), 'a reload stays signed in');

// 5. The phone has no Phone & devices page and cannot manage devices
await run(`location.hash = ''`);
const tab = await run(`[...document.querySelectorAll('button, a')].some((b) => /Phone & devices/.test(b.textContent))`);
check(tab === false, 'the phone does not offer Phone & devices');

// 6. A removed device is sent back to pairing
await owner('DELETE', `/api/v1/remote/devices/${devices[0].id}`);
await load();
const after = await run(`document.body.innerText`);
check(after.includes('Pair this device again') && after.includes('was removed'), 'a removed phone is told so and asked to pair again');
await shot('4-removed');

// 7. Access off: the pairing code is refused
await owner('PUT', '/api/v1/remote', { enabled: false });
check(!(await fetch(REMOTE + '/api/v1/health').then((r) => r.ok).catch(() => false)), 'with phone access switched off nothing listens on the phone port');

ws.close(); proc.kill();
console.log(failures.length ? `\n${failures.length} FAILED` : '\nall passed');
console.log('screenshots:', OUT);
process.exit(failures.length ? 1 : 0);
