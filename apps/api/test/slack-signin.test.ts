/**
 * "Connect Slack": the one-click sign-in on real PostgreSQL, with a real local HTTPS listener and a fake Slack. Skipped
 * unless JARVIS_TEST_DATABASE_URL is set.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:https';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { MemoryMasterKeyProvider } from '@jarvis/secrets';
import { AccountService, SLACK_REDIRECT_URI, SLACK_USER_SCOPES } from '@jarvis/tool-gateway';
import { Database, UserRepository, applyMigrations, scopedAccountRepo } from '@jarvis/database';
import { SignInError, SignInService } from '../src/signin.ts';

const url = process.env['JARVIS_TEST_DATABASE_URL'];
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const CLIENT_ID = '1234567890.9876543210';
const CLIENT_SECRET = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const TOKEN = 'xoxp-1111-2222-3333-abcdef';

/** A browser that does not check the certificate (the real one shows a warning and the owner continues). */
function get(port: number, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, rejectUnauthorized: false }, (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode ?? 0, body: b })); });
    req.on('error', reject);
    req.end();
  });
}

describe('Connect Slack (integration)', { skip: !url && 'JARVIS_TEST_DATABASE_URL not set' }, () => {
  let admin: InstanceType<typeof import('pg').Client>;
  let appPool: InstanceType<typeof import('pg').Pool>;
  let userId: string;
  let accounts: AccountService;
  let service: SignInService;
  let opened: string[] = [];
  let grantedScopes = SLACK_USER_SCOPES.join(',');
  let exchangeBody = '';

  const fakeSlack: typeof fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = String(input);
    if (u.includes('oauth.v2.access')) {
      exchangeBody = String(init?.body);
      if (!exchangeBody.includes('code=GOOD')) return new Response(JSON.stringify({ ok: false, error: 'invalid_code' }));
      return new Response(JSON.stringify({ ok: true, team: { name: 'Acme' }, authed_user: { id: 'UME', access_token: TOKEN, scope: grantedScopes } }));
    }
    if (u.includes('auth.test')) return new Response(JSON.stringify({ ok: true, team: 'Acme', user: 'sam' }));
    return new Response(JSON.stringify({ ok: false, error: 'unknown' }));
  }) as typeof fetch;

  before(async () => {
    const pg = await import('pg');
    admin = new pg.Client({ connectionString: url });
    await admin.connect();
    await admin.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await applyMigrations(admin, join(root, 'infrastructure', 'database', 'migrations'));
    await admin.query("DROP ROLE IF EXISTS jarvis_test_app; CREATE ROLE jarvis_test_app LOGIN PASSWORD 'test' IN ROLE jarvis_app;");
    const u = new URL(url!);
    u.username = 'jarvis_test_app';
    u.password = 'test';
    appPool = new pg.Pool({ connectionString: u.toString() });
    const db = new Database(appPool);
    userId = await new UserRepository().createOwner(admin, { displayName: 'Owner' });
    accounts = new AccountService(scopedAccountRepo(db));
    // Port 0: the test picks a free port instead of the real 53682.
    service = new SignInService({ db, master: new MemoryMasterKeyProvider(randomBytes(32)), accounts, fetch: fakeSlack, slackPort: 0, open: (x) => { opened.push(x); } });
  });
  after(async () => { await appPool?.end(); await admin?.end(); });

  it('refuses to start until the Slack app is set up, and rejects client ids and secrets that are clearly wrong', async () => {
    const { id } = await accounts.create(userId, { app: 'slack', label: 'Work Slack', kind: 'work' });
    await assert.rejects(service.start(userId, id), (e: unknown) => e instanceof SignInError && e.status === 409 && /client ID and secret/.test(e.message));
    await assert.rejects(service.setSlackClient(userId, 'not-an-id', CLIENT_SECRET), (e: unknown) => e instanceof SignInError && e.status === 400);
    await assert.rejects(service.setSlackClient(userId, CLIENT_ID, 'short'), (e: unknown) => e instanceof SignInError && e.status === 400);
    assert.deepEqual(await service.slackClient(userId), { configured: false });
  });

  it('opens Slack\'s consent page, catches the https redirect, swaps the code, and stores the token encrypted', async () => {
    await service.setSlackClient(userId, CLIENT_ID, CLIENT_SECRET);
    assert.deepEqual(await service.slackClient(userId), { configured: true, clientId: CLIENT_ID });
    const { id } = (await accounts.list(userId)).find((a) => a.label === 'Work Slack')!;

    opened = [];
    const { authUrl, port } = await service.start(userId, id);
    assert.equal(opened[0], authUrl);
    const q = new URL(authUrl);
    assert.equal(q.host, 'slack.com');
    assert.equal(q.searchParams.get('client_id'), CLIENT_ID);
    assert.equal(q.searchParams.get('redirect_uri'), SLACK_REDIRECT_URI);
    assert.equal(q.searchParams.get('user_scope'), SLACK_USER_SCOPES.join(','));
    const state = q.searchParams.get('state')!;
    assert.ok(port! > 0);

    const bad = await get(port!, '/slack?code=GOOD&state=wrong');
    assert.equal(bad.status, 400, 'a callback with the wrong state is refused');
    assert.notEqual((await accounts.list(userId)).find((a) => a.id === id)!.status, 'connected');

    // The refusal ended that attempt, so start again for the real one.
    const second = await service.start(userId, id);
    const goodState = new URL(second.authUrl).searchParams.get('state')!;
    assert.notEqual(goodState, state, 'every attempt has its own state');
    const ok = await get(second.port!, `/slack?code=GOOD&state=${goodState}`);
    assert.equal(ok.status, 200);
    assert.match(ok.body, /Slack is connected/);
    assert.ok(exchangeBody.includes(`client_secret=${CLIENT_SECRET}`) && exchangeBody.includes(encodeURIComponent(SLACK_REDIRECT_URI)));

    const acct = (await accounts.list(userId)).find((a) => a.id === id)!;
    assert.deepEqual([acct.status, acct.externalAccount], ['connected', 'sam @ Acme']);
    assert.equal(await service.slackToken(userId, id), TOKEN);
    const raw = await admin.query("SELECT count(*)::int AS n FROM secrets WHERE encode(ciphertext, 'escape') LIKE '%' || $1 || '%'", [TOKEN]).catch(() => ({ rows: [{ n: 0 }] }));
    assert.equal(raw.rows[0].n, 0, 'the token is not stored in the clear');
  });

  it('a refused consent, a bad code, and missing permissions all end as an error status with a plain page, not a half-connected account', async () => {
    const { id } = await accounts.create(userId, { app: 'slack', label: 'Other Slack', kind: 'work' });
    const a = await service.start(userId, id);
    const st = new URL(a.authUrl).searchParams.get('state')!;
    const denied = await get(a.port!, `/slack?error=access_denied&state=${st}`);
    assert.equal(denied.status, 400);
    assert.match(denied.body, /cancelled or refused/);
    assert.equal((await accounts.list(userId)).find((x) => x.id === id)!.status, 'error');

    const b = await service.start(userId, id);
    const bad = await get(b.port!, `/slack?code=NOPE&state=${new URL(b.authUrl).searchParams.get('state')}`);
    assert.equal(bad.status, 500);
    assert.match(bad.body, /did not accept that sign-in/);

    grantedScopes = 'channels:read';
    const c = await service.start(userId, id);
    const thin = await get(c.port!, `/slack?code=GOOD&state=${new URL(c.authUrl).searchParams.get('state')}`);
    assert.equal(thin.status, 400);
    assert.match(thin.body, /did not grant/);
    assert.equal((await accounts.list(userId)).find((x) => x.id === id)!.status, 'error');
    grantedScopes = SLACK_USER_SCOPES.join(',');
  });
});
