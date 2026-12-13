import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Exec } from '../src/exec.ts';
import { ALLOWED_TOOLS, DENIED_TOOLS } from '../src/developer.ts';
import { RTK_ALLOWED_TOOLS, RTK_DENIED_TOOLS, addTotals, findRtk, readTotals, rtkSettings, savedBetween, savingsText } from '../src/rtk.ts';

const ok = (stdout: string) => ({ code: 0, stdout, stderr: '', timedOut: false });
const fail = { code: 1, stdout: '', stderr: '', timedOut: false };

test('RTK is found through the system, and only when it answers with a version', async () => {
  const calls: string[] = [];
  const run: Exec = async (cmd, args) => { calls.push(`${cmd} ${args.join(' ')}`); return cmd === 'where' ? ok('C:\\Tools\\rtk.exe\r\nC:\\Other\\rtk.exe\r\n') : ok('rtk 1.2.0\n'); };
  assert.deepEqual(await findRtk(run, 'win32'), { path: 'C:\\Tools\\rtk.exe', version: '1.2.0' });
  assert.equal(calls[0], 'where rtk');
  assert.equal((await findRtk(async () => fail, 'linux')), undefined, 'not installed');
  assert.equal((await findRtk(async (cmd) => (cmd === 'which' ? ok('/usr/bin/rtk\n') : ok('garbage')), 'linux')), undefined, 'no version, no RTK');
  assert.equal((await findRtk(async () => { throw new Error('spawn failed'); })), undefined, 'a failure to look is not a crash');
});

test('the settings route every shell command through the hook, with a path that survives the shell', () => {
  const s = JSON.parse(rtkSettings({ path: 'C:\\Program Files\\rtk\\rtk.exe' }));
  const h = s.hooks.PreToolUse[0];
  assert.equal(h.matcher, 'Bash');
  assert.equal(h.hooks[0].type, 'command');
  assert.equal(h.hooks[0].command, '"C:/Program Files/rtk/rtk.exe" hook claude || true', 'a failing hook never blocks a command');
});

test('the rtk forms the agent may run are exactly the commands it may already run, and never wider', () => {
  // Every allowed rtk form corresponds to an allowed plain command.
  const plain = new Set(ALLOWED_TOOLS);
  const corresponds = (rule: string): boolean => {
    const inner = rule.replace(/^Bash\(rtk /, '').replace(/:\*\)$/, '');
    if (inner === 'tsc') return plain.has('Bash(npx:*)');
    return [...plain].some((p) => p === `Bash(${inner}:*)`);
  };
  for (const r of RTK_ALLOWED_TOOLS) assert.ok(corresponds(r), `${r} has a plain equivalent that is already allowed`);
  // Nothing that is denied for the plain command is allowed in its rtk form, and no catch-all is granted.
  for (const d of DENIED_TOOLS.filter((x) => x.startsWith('Bash('))) {
    const inner = d.replace(/^Bash\(/, '').replace(/:\*\)$/, '');
    assert.ok(!RTK_ALLOWED_TOOLS.some((r) => r.includes(`rtk ${inner}`)), `rtk ${inner} stays unallowed`);
  }
  assert.ok(!RTK_ALLOWED_TOOLS.includes('Bash(rtk:*)') && !RTK_ALLOWED_TOOLS.some((r) => /rtk (err|summary|proxy|test|git:)/.test(r)), 'no rtk subcommand that runs arbitrary commands');
});

test('totals are read from "rtk gain" and a bad answer is just no reading', async () => {
  const json = JSON.stringify({ summary: { total_commands: 9, total_input: 40000, total_output: 28000, total_saved: 12000 } });
  assert.deepEqual(await readTotals({ path: 'rtk' }, async () => ok(json)), { commands: 9, input: 40000, output: 28000, saved: 12000 });
  assert.equal(await readTotals({ path: 'rtk' }, async () => ok('not json')), undefined);
  assert.equal(await readTotals({ path: 'rtk' }, async () => fail), undefined);
  assert.deepEqual(await readTotals({ path: 'rtk' }, async () => ok('{"summary":{}}')), { commands: 0, input: 0, output: 0, saved: 0 });
});

test('what one run saved is the difference of two readings, never negative, and unknown when a reading is missing', () => {
  const a = { commands: 2, input: 1000, output: 600, saved: 400 };
  const b = { commands: 5, input: 4000, output: 1500, saved: 2500 };
  assert.deepEqual(savedBetween(a, b), { commands: 3, input: 3000, output: 900, saved: 2100 });
  assert.deepEqual(savedBetween(b, a), { commands: 0, input: 0, output: 0, saved: 0 }, 'a reset in between counts as nothing');
  assert.equal(savedBetween(undefined, b), undefined);
  assert.equal(savedBetween(a, undefined), undefined);
  assert.deepEqual(addTotals(a, b), { commands: 7, input: 5000, output: 2100, saved: 2900 });
  assert.equal(addTotals(undefined, undefined), undefined);
});

test('the savings are described plainly, and only when something was saved', () => {
  assert.equal(savingsText({ commands: 9, input: 0, output: 0, saved: 12400 }), 'Saved about 12.4k tokens across 9 commands');
  assert.equal(savingsText({ commands: 1, input: 0, output: 0, saved: 350 }), 'Saved about 350 tokens across 1 command');
  assert.equal(savingsText({ commands: 4, input: 10, output: 10, saved: 0 }), undefined);
  assert.equal(savingsText(undefined), undefined);
});

test('every denied command is denied in its rtk form too, so a rewrite cannot get past a deny', () => {
  const d = RTK_DENIED_TOOLS(DENIED_TOOLS);
  for (const r of ['Bash(rtk git push:*)', 'Bash(rtk git remote:*)', 'Bash(rtk curl:*)', 'Bash(rtk rm:*)']) assert.ok(d.includes(r), r);
  assert.ok(!d.some((x) => x.startsWith('WebFetch')), 'only shell rules are mirrored');
});
