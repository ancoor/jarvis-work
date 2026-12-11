import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { McpClient, McpToolHost, ToolGateway, toolsFromMcp } from '../src/index.ts';
import type { IntegrationAccount } from '../src/index.ts';

const server = fileURLToPath(new URL('./fixtures/fake-mcp-server.mjs', import.meta.url));
const config = { command: process.execPath, args: [server] };

test('connects, lists tools and calls one, joining text parts', async () => {
  const c = await McpClient.connect(config);
  try {
    const tools = await c.listTools();
    assert.deepEqual(tools.map((t) => t.name), ['echo', 'send_mail', 'mystery']);
    const r = await c.callTool('echo', { text: 'hi' });
    assert.equal(r.isError, false);
    assert.equal(r.content, 'echo: hi\nsecond part');
  } finally {
    c.close();
  }
});

test('a tool-reported failure is an error result, and an unknown tool rejects', async () => {
  const c = await McpClient.connect(config);
  try {
    const f = await c.callTool('fail', {});
    assert.deepEqual([f.isError, f.content], [true, 'tool failed']);
    await assert.rejects(c.callTool('nope', {}), /unknown tool nope/);
  } finally {
    c.close();
  }
});

test('a call that never answers times out instead of hanging', async () => {
  const c = await McpClient.connect({ ...config, requestTimeoutMs: 2000 });
  try {
    await assert.rejects(c.callTool('hang', {}), /timed out/);
  } finally {
    c.close();
  }
});

test('least privilege: the server sees only the environment we give it', async () => {
  process.env['JARVIS_TEST_SECRET'] = 'do-not-leak';
  const c = await McpClient.connect({ ...config, env: { EXTRA: 'given' } });
  try {
    const r = await c.callTool('env', {});
    assert.deepEqual(JSON.parse(r.content), { secret: null, extra: 'given' });
  } finally {
    c.close();
    delete process.env['JARVIS_TEST_SECRET'];
  }
});

test('a server that cannot start is a clear error', async () => {
  await assert.rejects(McpClient.connect({ command: 'definitely-not-a-real-program-xyz', args: [] }), /could not start/i);
});

test('tools get levels from the owner\'s map, and anything unlisted is treated as high-impact', async () => {
  const c = await McpClient.connect(config);
  try {
    const tools = toolsFromMcp(await c.listTools(), { app: 'fake', external: true, levels: { echo: 'read', send_mail: 'high_impact' } });
    const by = Object.fromEntries(tools.map((t) => [t.name, t]));
    assert.equal(by['Echo']?.level, 'read');
    assert.equal(by['Send mail']?.level, 'high_impact');
    assert.equal(tools.find((t) => t.id === 'fake.mystery')?.level, 'high_impact', 'unknown tools get the strictest level');
    assert.equal(tools.find((t) => t.id === 'fake.echo')?.remoteName, 'echo');
  } finally {
    c.close();
  }
});

test('through the gateway: an MCP read runs, an MCP high-impact call waits for approval', async () => {
  const c = await McpClient.connect(config);
  try {
    const tools = toolsFromMcp(await c.listTools(), { app: 'fake', external: true, levels: { echo: 'read', send_mail: 'high_impact' } });
    const account: IntegrationAccount = { id: 'a1', app: 'fake', label: 'Fake', kind: 'personal', enabled: true, status: 'connected' };
    const gw = new ToolGateway({
      tools, accounts: async () => [account], host: new McpToolHost({ fake: c }), audit: () => {},
      approvalTtlMs: 60_000, rate: { capacity: 10, refillPerSecond: 1 },
    });
    const ws = { id: 'w', type: 'personal' as const, localOnly: false };
    const ok = await gw.execute({ toolId: 'fake.echo', workspace: ws, args: { text: 'yo' }, untrustedSources: [] });
    assert.ok(ok.kind === 'ok' && ok.content.startsWith('echo: yo'));
    const held = await gw.execute({ toolId: 'fake.send_mail', workspace: ws, args: {}, untrustedSources: [] });
    assert.ok(held.kind === 'needs_approval');
  } finally {
    c.close();
  }
});
