/**
 * Google sign-in on real PostgreSQL: the loopback callback, state checking, token
 * exchange (fake Google), encrypted storage, and account status. Skipped unless
 * JARVIS_TEST_DATABASE_URL is set.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { MemoryMasterKeyProvider } from '@jarvis/secrets';
import { AccountService } from '@jarvis/tool-gateway';
import { Database, UserRepository, applyMigrations, scopedAccountRepo } from '@jarvis/database';
import { SignInError, SignInService } from '../src/signin.ts';

const url = process.env['JARVIS_TEST_DATABASE_URL'];
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

describe('google sign-in (integration)', { skip: !url && 'JARVIS_TEST_DATABASE_URL not set' }, () => {
  let admin: InstanceType<typeof import('pg').Client>;
  let appPool: InstanceType<typeof import('pg').Pool>;
  let db: Database;
  let userId: string;
  let accounts: AccountService;
  let service: SignInService;
  let master: MemoryMasterKeyProvider;
  let opened: string[] = [];
  const idToken = `x.${Buffer.from(JSON.stringify({ email: 'me@example.com' })).toString('base64url')}.y`;
  const fakeGoogle: typeof fetch = (async () => new Response(JSON.stringify({ access_token: 'at', refresh_token: 'REFRESH-TOKEN-PLAINTEXT', expires_in: 3600, id_token: idToken, scope: 'openid email https://www.googleapis.com/auth/gmail.readonly' }), { status: 200 })) as typeof fetch;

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
    db = new Database(appPool);
    userId = await new UserRepository().createOwner(admin, { displayName: 'Owner' });
    accounts = new AccountService(scopedAccountRepo(db));
    master = new MemoryMasterKeyProvider(randomBytes(32));
    service = new SignInService({ db, master, accounts, fetch: fakeGoogle, open: (u2) => { opened.push(u2); } });
  });

  after(async () => { await appPool?.end(); await admin?.end(); });

  it('refuses to start before the Google client is set up, and rejects a malformed client id', async () => {
    const { id } = await accounts.create(userId, { app: 'gmail', label: 'Home', kind: 'personal' });
    await assert.rejects(service.start(userId, id), (e: unknown) => e instanceof SignInError && e.status === 409);
    await assert.rejects(service.setGoogleClient(userId, 'not-a-client-id', 'secret-secret'), (e: unknown) => e instanceof SignInError && e.status === 400);
    assert.deepEqual(await service.googleClient(userId), { configured: false });
  });

  it('stores the client, signs in through the loopback callback, and keeps the token encrypted', async () => {
    await service.setGoogleClient(userId, 'abc123.apps.googleusercontent.com', 'client-secret-123');
    assert.deepEqual(await service.googleClient(userId), { configured: true, clientId: 'abc123.apps.googleusercontent.com' });
    const { id } = (await accounts.list(userId)).find((a) => a.label === 'Home')!;

    opened = [];
    const { authUrl } = await service.start(userId, id);
    assert.equal(opened[0], authUrl);
    const q = new URL(authUrl);
    const redirect = new URL(q.searchParams.get('redirect_uri')!);
    assert.equal(redirect.hostname, '127.0.0.1');
    assert.match(q.searchParams.get('scope')!, /gmail\.readonly/);

    // A callback with the wrong state is refused and does not sign anyone in.
    const bad = await fetch(`${redirect.origin}/callback?code=zzz&state=wrong`);
    assert.equal(bad.status, 400);
    assert.equal((await accounts.list(userId)).find((a) => a.id === id)!.status, 'error');

    // Start again and complete properly.
    opened = [];
    const second = await service.start(userId, id);
    const q2 = new URL(second.authUrl);
    const redirect2 = new URL(q2.searchParams.get('redirect_uri')!);
    const ok = await fetch(`${redirect2.origin}/callback?code=good&state=${q2.searchParams.get('state')}`);
    assert.equal(ok.status, 200);
    assert.match(await ok.text(), /signed in/i);

    const account = (await accounts.list(userId)).find((a) => a.id === id)!;
    assert.equal(account.status, 'connected');
    assert.equal(account.externalAccount, 'me@example.com');
    assert.equal(await service.refreshToken(userId, id), 'REFRESH-TOKEN-PLAINTEXT');

    const raw = JSON.stringify((await admin.query('SELECT * FROM secrets')).rows);
    assert.equal(raw.includes('REFRESH-TOKEN-PLAINTEXT'), false, 'no plaintext token in the database');
    assert.equal(raw.includes('client-secret-123'), false, 'no plaintext client secret either');
  });

  it('gives a cached access token from the stored refresh token', async () => {
    const { id } = (await accounts.list(userId)).find((a) => a.label === 'Home')!;
    let calls = 0;
    const s2 = new SignInService({ db, master, accounts, fetch: (async () => { calls++; return new Response(JSON.stringify({ access_token: 'ACCESS', expires_in: 3600 }), { status: 200 }); }) as typeof fetch });
    assert.equal(await s2.accessToken(userId, id), 'ACCESS');
    assert.equal(await s2.accessToken(userId, id), 'ACCESS');
    assert.equal(calls, 1, 'second call uses the cache');
    // A revoked grant marks the account as needing attention.
    const s3 = new SignInService({ db, master, accounts, fetch: (async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })) as typeof fetch });
    await assert.rejects(s3.accessToken(userId, id), /sign in again/i);
    assert.equal((await accounts.list(userId)).find((a) => a.id === id)!.status, 'error');
  });

  it('does not report signed in when Google did not grant the Gmail permission', async () => {
    const noScope: typeof fetch = (async () => new Response(JSON.stringify({ access_token: 'at', refresh_token: 'rt', expires_in: 3600, id_token: idToken, scope: 'openid email' }), { status: 200 })) as typeof fetch;
    const s4 = new SignInService({ db, master, accounts, fetch: noScope, open: () => {} });
    const { id } = (await accounts.list(userId)).find((a) => a.label === 'Home')!;
    const { authUrl } = await s4.start(userId, id);
    const q = new URL(authUrl);
    const res = await fetch(`${new URL(q.searchParams.get('redirect_uri')!).origin}/callback?code=c&state=${q.searchParams.get('state')}`);
    assert.equal(res.status, 400);
    assert.match(await res.text(), /did not grant permission/);
    assert.equal((await accounts.list(userId)).find((a) => a.id === id)!.status, 'error');
  });

  it('the loopback listener closes after use', async () => {
    const { id } = (await accounts.list(userId)).find((a) => a.label === 'Home')!;
    const { authUrl } = await service.start(userId, id);
    const q = new URL(authUrl);
    const redirect = new URL(q.searchParams.get('redirect_uri')!);
    await fetch(`${redirect.origin}/callback?code=good&state=${q.searchParams.get('state')}`);
    await new Promise((r) => setTimeout(r, 100));
    await assert.rejects(fetch(`${redirect.origin}/callback?code=again&state=${q.searchParams.get('state')}`));
  });

  it('connects Slack from a pasted token: checked, stored encrypted, and rejected when Slack says no', async () => {
    const ok: typeof fetch = (async () => new Response(JSON.stringify({ ok: true, team: 'Acme', user: 'sam' }))) as typeof fetch;
    const slack = new SignInService({ db, master, accounts, fetch: ok });
    const { id } = await accounts.create(userId, { app: 'slack', label: 'Work Slack', kind: 'work' });
    await assert.rejects(slack.connectSlackToken(userId, id, 'hunter2'), (e: unknown) => e instanceof SignInError && e.status === 400);
    await assert.rejects(slack.slackToken(userId, id), (e: unknown) => e instanceof SignInError && e.status === 409);
    await slack.connectSlackToken(userId, id, 'xoxp-test-token-123456');
    assert.equal(await slack.slackToken(userId, id), 'xoxp-test-token-123456');
    const acct = (await accounts.list(userId)).find((a) => a.id === id)!;
    assert.equal(acct.status, 'connected');
    assert.equal(acct.externalAccount, 'sam @ Acme');
    const raw = await admin.query("SELECT convert_from(ciphertext, 'UTF8') AS t FROM secrets WHERE label = 'Slack token'").catch(() => undefined);
    if (raw) assert.ok(!raw.rows.some((r: { t: string }) => r.t.includes('xoxp-test')));
    const no: typeof fetch = (async () => new Response(JSON.stringify({ ok: false, error: 'invalid_auth' }))) as typeof fetch;
    await assert.rejects(new SignInService({ db, master, accounts, fetch: no }).connectSlackToken(userId, id, 'xoxp-other-token-999999'), /rejected/);
    assert.equal((await accounts.list(userId)).find((a) => a.id === id)!.status, 'error');
  });
});
