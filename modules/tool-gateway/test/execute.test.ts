import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ToolGateway } from '../src/index.ts';
import type { AuditEntry, IntegrationAccount, ToolDef, ToolHost, WorkspaceInfo } from '../src/index.ts';

const personalWs: WorkspaceInfo = { id: 'ws-p', type: 'personal', localOnly: false };
const companyWs: WorkspaceInfo = { id: 'ws-c', type: 'company', localOnly: false };
const connected = (id: string, kind: 'work' | 'personal', app = 'gmail'): IntegrationAccount => ({ id, app, label: id, kind, enabled: true, status: 'connected' });

const tools: ToolDef[] = [
  { id: 'gmail.read', app: 'gmail', name: 'Read email', level: 'read', external: true },
  { id: 'gmail.send', app: 'gmail', name: 'Send email', level: 'high_impact', external: true, destinationArgs: ['to'] },
];

function setup(accounts: IntegrationAccount[], over: { capacity?: number } = {}) {
  const calls: { tool: string; account: string | undefined; args: unknown }[] = [];
  const audit: AuditEntry[] = [];
  let now = 0;
  const host: ToolHost = {
    call: async (tool, account, args) => {
      calls.push({ tool: tool.id, account: account?.id, args });
      return { content: `result of ${tool.id}` };
    },
  };
  const gw = new ToolGateway({
    tools, accounts: async () => accounts, host, audit: (e) => audit.push(e), now: () => now, approvalTtlMs: 60_000,
    rate: { capacity: over.capacity ?? 5, refillPerSecond: 1 },
  });
  return { gw, calls, audit, advance: (ms: number) => { now += ms; } };
}

test('a read runs on the right account, its output is labelled untrusted, and it is audited', async () => {
  const { gw, calls, audit } = setup([connected('home', 'personal')]);
  const r = await gw.execute({ toolId: 'gmail.read', workspace: personalWs, args: { q: 'invoices' }, untrustedSources: [] });
  assert.ok(r.kind === 'ok');
  assert.equal(r.trust, 'untrusted');
  assert.equal(r.source, 'Read email via home');
  assert.deepEqual(calls.map((c) => [c.tool, c.account]), [['gmail.read', 'home']]);
  assert.equal(audit.length, 1);
  assert.equal(audit[0]!.decision, 'allow');
  assert.equal(audit[0]!.accountKind, 'personal');
});

test('a company workspace uses the work account, a personal one the personal account', async () => {
  const { gw, calls } = setup([connected('home', 'personal'), connected('acme', 'work')]);
  await gw.execute({ toolId: 'gmail.read', workspace: companyWs, args: {}, untrustedSources: [] });
  await gw.execute({ toolId: 'gmail.read', workspace: personalWs, args: {}, untrustedSources: [] });
  assert.deepEqual(calls.map((c) => c.account), ['acme', 'home']);
});

test('two eligible accounts: the owner must choose, and nothing runs', async () => {
  const { gw, calls } = setup([connected('a', 'personal'), connected('b', 'personal')]);
  const r = await gw.execute({ toolId: 'gmail.read', workspace: personalWs, args: {}, untrustedSources: [] });
  assert.ok(r.kind === 'choose_account' && r.candidates.length === 2);
  assert.equal(calls.length, 0);
  const picked = await gw.execute({ toolId: 'gmail.read', workspace: personalWs, args: {}, untrustedSources: [], accountId: 'b' });
  assert.ok(picked.kind === 'ok');
  assert.equal(calls[0]!.account, 'b');
});

test('no usable account is a clear denial, not a failure', async () => {
  const { gw, calls } = setup([{ ...connected('home', 'personal'), status: 'needs_sign_in' }]);
  const r = await gw.execute({ toolId: 'gmail.read', workspace: personalWs, args: {}, untrustedSources: [] });
  assert.ok(r.kind === 'denied' && /account/i.test(r.reason));
  assert.equal(calls.length, 0);
});

test('a high-impact call waits for approval, runs only after an explicit yes, and only once', async () => {
  const { gw, calls, audit } = setup([connected('home', 'personal')]);
  const r = await gw.execute({ toolId: 'gmail.send', workspace: personalWs, args: { to: 'a@b.c', body: 'hi' }, untrustedSources: ['web page'] });
  assert.ok(r.kind === 'needs_approval');
  assert.equal(r.prompt.action, 'Send email');
  assert.deepEqual(r.prompt.targets, ['a@b.c']);
  assert.deepEqual(r.prompt.untrustedSources, ['web page']);
  assert.equal(calls.length, 0, 'nothing is sent before approval');

  const done = await gw.resolveApproval(r.approvalId, true);
  assert.ok(done.kind === 'ok');
  assert.equal(calls.length, 1);
  const again = await gw.resolveApproval(r.approvalId, true);
  assert.ok(again.kind === 'denied', 'an approval is single-use');
  assert.equal(calls.length, 1);
  assert.deepEqual(audit.map((a) => a.decision), ['approve', 'allow']);
});

test('denying an approval runs nothing', async () => {
  const { gw, calls } = setup([connected('home', 'personal')]);
  const r = await gw.execute({ toolId: 'gmail.send', workspace: personalWs, args: { to: 'a@b.c' }, untrustedSources: [] });
  assert.ok(r.kind === 'needs_approval');
  const d = await gw.resolveApproval(r.approvalId, false);
  assert.ok(d.kind === 'denied');
  assert.equal(calls.length, 0);
});

test('silence is never approval: an old request is refused', async () => {
  const { gw, calls, advance } = setup([connected('home', 'personal')]);
  const r = await gw.execute({ toolId: 'gmail.send', workspace: personalWs, args: { to: 'a@b.c' }, untrustedSources: [] });
  assert.ok(r.kind === 'needs_approval');
  advance(61_000);
  const late = await gw.resolveApproval(r.approvalId, true);
  assert.ok(late.kind === 'denied' && /expired/i.test(late.reason));
  assert.equal(calls.length, 0);
  assert.ok((await gw.resolveApproval('unknown-id', true)).kind === 'denied');
});

test('pending approvals can be listed for the approvals screen', async () => {
  const { gw } = setup([connected('home', 'personal')]);
  const r = await gw.execute({ toolId: 'gmail.send', workspace: personalWs, args: { to: 'a@b.c' }, untrustedSources: [] });
  assert.ok(r.kind === 'needs_approval');
  assert.deepEqual(gw.pendingApprovals().map((p) => p.id), [r.approvalId]);
  await gw.resolveApproval(r.approvalId, false);
  assert.deepEqual(gw.pendingApprovals(), []);
});

test('rate limiting is per account and tool, with a clear result', async () => {
  const { gw, calls, advance } = setup([connected('home', 'personal')], { capacity: 2 });
  const run = () => gw.execute({ toolId: 'gmail.read', workspace: personalWs, args: {}, untrustedSources: [] });
  assert.ok((await run()).kind === 'ok');
  assert.ok((await run()).kind === 'ok');
  assert.ok((await run()).kind === 'rate_limited');
  assert.equal(calls.length, 2);
  advance(1_000);
  assert.ok((await run()).kind === 'ok');
});

test('a tool that fails reports an error result and is audited, never crashing the caller', async () => {
  const audit: AuditEntry[] = [];
  const gw = new ToolGateway({
    tools, accounts: async () => [connected('home', 'personal')], audit: (e) => audit.push(e),
    host: { call: async () => { throw new Error('mailbox offline'); } }, approvalTtlMs: 1000, rate: { capacity: 5, refillPerSecond: 1 },
  });
  const r = await gw.execute({ toolId: 'gmail.read', workspace: personalWs, args: {}, untrustedSources: [] });
  assert.ok(r.kind === 'error' && /mailbox offline/.test(r.message));
  assert.equal(audit.length, 1);
});

test('unknown tools are denied; secrets are denied even after an approval would have been possible', async () => {
  const { gw, calls } = setup([connected('home', 'personal')]);
  assert.ok((await gw.execute({ toolId: 'nope', workspace: personalWs, args: {}, untrustedSources: [] })).kind === 'denied');
  const leak = await gw.execute({ toolId: 'gmail.send', workspace: personalWs, args: { to: 'a@b.c', body: 'key sk-ant-api03-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }, untrustedSources: [] });
  assert.ok(leak.kind === 'denied' && /secret/i.test(leak.reason));
  assert.equal(calls.length, 0);
});
