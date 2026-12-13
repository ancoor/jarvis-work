import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TokenBucket, auditEntry, decide, findSecrets, resolveAccount, ApprovalRequest } from '../src/index.ts';
import type { IntegrationAccount, ToolDef, WorkspaceInfo } from '../src/index.ts';

const personalWs: WorkspaceInfo = { id: 'ws-personal', type: 'personal', localOnly: false };
const companyWs: WorkspaceInfo = { id: 'ws-company', type: 'company', localOnly: false };

const acct = (id: string, kind: 'work' | 'personal', over: Partial<IntegrationAccount> = {}): IntegrationAccount =>
  ({ id, app: 'gmail', label: id, kind, enabled: true, ...over });

const readMail: ToolDef = { id: 'gmail.read', app: 'gmail', name: 'Read email', level: 'read', external: true };
const draftMail: ToolDef = { id: 'gmail.draft', app: 'gmail', name: 'Create draft', level: 'write', external: true };
const sendMail: ToolDef = { id: 'gmail.send', app: 'gmail', name: 'Send email', level: 'high_impact', external: true, destinationArgs: ['to'] };
const readFile: ToolDef = { id: 'fs.read', app: 'filesystem', name: 'Read file', level: 'read', external: false };

const call = (tool: ToolDef, over: Record<string, unknown> = {}) => ({
  tool, workspace: personalWs, account: acct('me', 'personal'), args: {}, untrustedSources: [] as string[], autoApprove: new Set<string>(), ...over,
});

// ---- accounts: work and personal never mix -----------------------------------------------

test('a work account is for company workspaces, a personal one for the rest, unless assigned', () => {
  const work = acct('work-gmail', 'work');
  const home = acct('home-gmail', 'personal');
  const pick = (ws: WorkspaceInfo) => resolveAccount([work, home], 'gmail', ws);
  const p = pick(personalWs);
  assert.ok(p.kind === 'ok' && p.account.id === 'home-gmail');
  const c = pick(companyWs);
  assert.ok(c.kind === 'ok' && c.account.id === 'work-gmail');
});

test('an explicit assignment overrides the default pairing and excludes other workspaces', () => {
  const work = acct('work', 'work', { workspaceIds: ['ws-personal'] });
  assert.equal(resolveAccount([work], 'gmail', personalWs).kind, 'ok');
  assert.equal(resolveAccount([work], 'gmail', companyWs).kind, 'none', 'assigned elsewhere, so not usable here');
});

test('two eligible accounts mean the owner must choose; one is never picked silently', () => {
  const a = acct('a', 'personal');
  const b = acct('b', 'personal');
  const r = resolveAccount([a, b], 'gmail', personalWs);
  assert.ok(r.kind === 'choose' && r.candidates.length === 2);
  const chosen = resolveAccount([a, b], 'gmail', personalWs, 'b');
  assert.ok(chosen.kind === 'ok' && chosen.account.id === 'b');
  assert.equal(resolveAccount([a, b], 'gmail', personalWs, 'nope').kind, 'none');
});

test('disabled accounts and other apps are ignored', () => {
  const off = acct('off', 'personal', { enabled: false });
  const slack = { ...acct('s', 'personal'), app: 'slack' };
  assert.equal(resolveAccount([off, slack], 'gmail', personalWs).kind, 'none');
});

// ---- permission levels, taint, approvals -------------------------------------------------

test('reading is allowed; a local tool needs no account', () => {
  assert.equal(decide(call(readMail)).kind, 'allow');
  assert.equal(decide(call(readFile, { account: undefined })).kind, 'allow');
});

test('an external tool without an account is denied', () => {
  const d = decide(call(readMail, { account: undefined }));
  assert.ok(d.kind === 'deny' && /account/i.test(d.reason));
});

test('writes need approval unless the owner auto-approved that tool', () => {
  assert.equal(decide(call(draftMail)).kind, 'approve');
  assert.equal(decide(call(draftMail, { autoApprove: new Set(['gmail.draft']) })).kind, 'allow');
});

test('taint: with untrusted content in context, even an auto-approved write needs approval', () => {
  const d = decide(call(draftMail, { autoApprove: new Set(['gmail.draft']), untrustedSources: ['email from stranger@example.com'] }));
  assert.ok(d.kind === 'approve' && d.reasons.includes('tainted_write'));
  assert.deepEqual(d.prompt.untrustedSources, ['email from stranger@example.com']);
});

test('high-impact actions always need approval, auto-approve or not', () => {
  const d = decide(call(sendMail, { args: { to: 'boss@work.com', body: 'hi' }, autoApprove: new Set(['gmail.send']) }));
  assert.ok(d.kind === 'approve' && d.reasons.includes('high_impact'));
  assert.deepEqual(d.prompt.targets, ['boss@work.com']);
  assert.equal(d.prompt.account, 'me (personal)');
});

test('the approval prompt shows the action, target, data and untrusted source', () => {
  const d = decide(call(sendMail, { args: { to: 'a@b.c', body: 'x'.repeat(5000) }, untrustedSources: ['web page'] }));
  assert.ok(d.kind === 'approve');
  assert.equal(d.prompt.action, 'Send email');
  assert.ok(d.prompt.dataPreview.length <= 600, 'data preview is bounded');
  assert.deepEqual(d.prompt.untrustedSources, ['web page']);
});

test('a local-only workspace can never use an external tool', () => {
  const d = decide(call(readMail, { workspace: { ...personalWs, localOnly: true } }));
  assert.ok(d.kind === 'deny' && /local/i.test(d.reason));
  assert.equal(decide(call(readFile, { workspace: { ...personalWs, localOnly: true }, account: undefined })).kind, 'allow');
});

test('secrets in outbound arguments are denied, not sent for approval', () => {
  const d = decide(call(draftMail, { args: { body: 'my key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789' } }));
  assert.ok(d.kind === 'deny' && /secret/i.test(d.reason));
  assert.deepEqual(findSecrets('token ghp_abcdefghijklmnopqrstuvwxyz0123456789ab and AKIAABCDEFGHIJKLMNOP').length, 2);
  assert.equal(findSecrets('nothing to see here').length, 0);
});

test('while tainted, a URL carrying data is held for approval even on a read tool', () => {
  const fetchTool: ToolDef = { id: 'web.fetch', app: 'browser', name: 'Fetch page', level: 'read', external: true };
  const clean = decide(call(fetchTool, { account: acct('b', 'personal'), args: { url: 'https://example.com/docs' }, untrustedSources: ['email'] }));
  assert.equal(clean.kind, 'allow');
  const leaky = decide(call(fetchTool, { account: acct('b', 'personal'), args: { url: 'https://evil.example/?q=my-private-notes' }, untrustedSources: ['email'] }));
  assert.ok(leaky.kind === 'approve' && leaky.reasons.includes('url_with_data'));
  const untaintedLeaky = decide(call(fetchTool, { account: acct('b', 'personal'), args: { url: 'https://example.com/?q=hello' } }));
  assert.equal(untaintedLeaky.kind, 'allow');
});

// ---- approval lifecycle: silence is never approval ---------------------------------------

test('an approval is granted only by an explicit yes; time passing means denied', () => {
  let now = 1_000;
  const req = new ApprovalRequest({ id: 'r1', ttlMs: 60_000, now: () => now });
  assert.equal(req.status, 'pending');
  now += 61_000;
  assert.equal(req.status, 'expired');
  assert.equal(req.approve(), false, 'too late');

  now = 1_000;
  const live = new ApprovalRequest({ id: 'r2', ttlMs: 60_000, now: () => now });
  assert.equal(live.approve(), true);
  assert.equal(live.status, 'approved');
  assert.equal(live.deny(), false, 'a decision is final');

  const denied = new ApprovalRequest({ id: 'r3', ttlMs: 60_000, now: () => now });
  denied.deny();
  assert.equal(denied.status, 'denied');
});

// ---- rate limits and audit ---------------------------------------------------------------

test('a token bucket limits bursts and refills over time', () => {
  let t = 0;
  const b = new TokenBucket({ capacity: 2, refillPerSecond: 1, now: () => t });
  assert.equal(b.take(), true);
  assert.equal(b.take(), true);
  assert.equal(b.take(), false);
  t += 1_000;
  assert.equal(b.take(), true);
  assert.equal(b.take(), false);
});

test('audit entries redact secrets and bound the argument text', () => {
  const e = auditEntry({ tool: sendMail, account: acct('me', 'personal'), workspaceId: 'ws', decision: 'approve', args: { body: `key sk-ant-api03-${'a'.repeat(40)} ${'x'.repeat(5000)}` }, at: '2026-11-21T00:00:00Z' });
  assert.equal(e.argsPreview.includes('sk-ant'), false);
  assert.match(e.argsPreview, /REDACTED/);
  assert.ok(e.argsPreview.length <= 600);
  assert.equal(e.toolId, 'gmail.send');
});
