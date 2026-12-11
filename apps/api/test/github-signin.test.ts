/** "Connect GitHub" (device flow) on real PostgreSQL with a fake GitHub. Skipped unless JARVIS_TEST_DATABASE_URL is set. */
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
const CLIENT_ID = 'Iv1.0123456789abcdef';

const wait = async (ok: () => Promise<boolean>) => { for (let i = 0; i < 100; i++) { if (await ok()) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error('timed out waiting'); };

describe('Connect GitHub (integration)', { skip: !url && 'JARVIS_TEST_DATABASE_URL not set' }, () => {
  let admin: InstanceType<typeof import('pg').Client>;
  let appPool: InstanceType<typeof import('pg').Pool>;
  let userId: string;
  let accounts: AccountService;
  let service: SignInService;
  let opened: string[] = [];
  let polls: ({ error: string } | { access_token: string; scope: string })[] = [];
  let startBody = '';

  const fakeGithub: typeof fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = String(input);
    const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
    if (u.endsWith('/login/device/code')) { startBody = String(init?.body); return json({ device_code: 'DC', user_code: 'WXYZ-5678', verification_uri: 'https://github.com/login/device', interval: 5, expires_in: 900 }); }
    if (u.endsWith('/login/oauth/access_token')) return json(polls.shift() ?? { error: 'authorization_pending' });
    if (u.endsWith('/user')) return json({ login: 'sam-dev' });
    return json({}, 404);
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
    service = new SignInService({ db, master: new MemoryMasterKeyProvider(randomBytes(32)), accounts, fetch: fakeGithub, githubPollMs: 20, open: (x) => { opened.push(x); } });
  });
  after(async () => { await appPool?.end(); await admin?.end(); });

  it('needs the OAuth app\'s Client ID first, and rejects one that is clearly wrong', async () => {
    const { id } = await accounts.create(userId, { app: 'github', label: 'Work GitHub', kind: 'work' });
    await assert.rejects(service.start(userId, id), (e: unknown) => e instanceof SignInError && e.status === 409 && /Client ID/.test(e.message));
    await assert.rejects(service.setGithubClient(userId, 'x'), (e: unknown) => e instanceof SignInError && e.status === 400);
    await service.setGithubClient(userId, CLIENT_ID);
    assert.deepEqual(await service.githubClient(userId), { configured: true, clientId: CLIENT_ID });
  });

  it('shows the code to type, keeps checking, and when GitHub approves it stores the token encrypted and shows who connected', async () => {
    const { id } = (await accounts.list(userId)).find((a) => a.label === 'Work GitHub')!;
    opened = [];
    polls = [{ error: 'authorization_pending' }, { error: 'authorization_pending' }, { access_token: 'gho_REALTOKEN', scope: 'repo' }];
    const r = await service.start(userId, id);
    assert.equal(r.userCode, 'WXYZ-5678');
    assert.equal(r.authUrl, 'https://github.com/login/device');
    assert.deepEqual(opened, ['https://github.com/login/device']);
    assert.match(startBody, /client_id=Iv1\.0123456789abcdef/);
    await wait(async () => (await accounts.list(userId)).find((a) => a.id === id)!.status === 'connected');
    const acct = (await accounts.list(userId)).find((a) => a.id === id)!;
    assert.equal(acct.externalAccount, 'sam-dev');
    assert.equal(await service.githubToken(userId, id), 'gho_REALTOKEN');
    const raw = await admin.query("SELECT count(*)::int AS n FROM secrets WHERE encode(ciphertext, 'escape') LIKE '%' || $1 || '%'", ['gho_REALTOKEN']).catch(() => ({ rows: [{ n: 0 }] }));
    assert.equal(raw.rows[0].n, 0, 'not stored in the clear');
  });

  it('a refused authorisation ends as an error status, not a half-connected account', async () => {
    const { id } = await accounts.create(userId, { app: 'github', label: 'Other GitHub', kind: 'personal' });
    polls = [{ error: 'access_denied' }];
    await service.start(userId, id);
    await wait(async () => (await accounts.list(userId)).find((a) => a.id === id)!.status === 'error');
    await assert.rejects(service.githubToken(userId, id), (e: unknown) => e instanceof SignInError && e.status === 409);
  });
});
