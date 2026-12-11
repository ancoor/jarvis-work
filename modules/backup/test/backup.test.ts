import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BackupError, BackupService, DB_ENTRY, backupKeyFrom, formatRecoveryKey, isDue, open, parseRecoveryKey, seal, toDelete } from '../src/index.ts';

const key = backupKeyFrom(Buffer.alloc(32, 7));

test('a sealed backup opens with the key and gives back every entry byte for byte', () => {
  const entries = [{ name: 'database.dump', data: Buffer.from('PGDMP-binary\u0000\u0001') }, { name: 'blobs/ab/cd', data: Buffer.alloc(5000, 9) }];
  const file = seal(entries, key, new Date('2026-11-21T10:00:00Z'));
  const { manifest, entries: back } = open(file, key);
  assert.equal(manifest.createdAt, '2026-11-21T10:00:00.000Z');
  assert.deepEqual(back.map((e) => [e.name, e.data.length]), [['database.dump', 14], ['blobs/ab/cd', 5000]]);
  assert.ok(back[1]!.data.equals(entries[1]!.data));
  assert.ok(!file.includes(Buffer.from('PGDMP')), 'nothing readable is left in the file');
});

test('the wrong key, a changed byte, a truncated file and a foreign file all fail clearly', () => {
  const file = seal([{ name: 'a', data: Buffer.from('hello world') }], key);
  assert.throws(() => open(file, backupKeyFrom(Buffer.alloc(32, 8))), BackupError);
  const flipped = Buffer.from(file);
  flipped[flipped.length - 20]! ^= 1;
  assert.throws(() => open(flipped, key), /wrong key, or the file was changed/);
  assert.throws(() => open(file.subarray(0, 20), key), BackupError);
  assert.throws(() => open(Buffer.from('not a backup at all, just some text'), key), /not a JARVIS backup/);
});

test('the recovery key round-trips and rejects typos', () => {
  const text = formatRecoveryKey(key);
  assert.match(text, /^([0-9a-f]{8}-){7}[0-9a-f]{8}$/);
  assert.ok(parseRecoveryKey(text.toUpperCase().replace(/-/g, ' ')).equals(key));
  assert.throws(() => parseRecoveryKey(text.slice(0, -1)), BackupError);
  assert.throws(() => parseRecoveryKey('z'.repeat(64)), BackupError);
});

test('retention keeps the newest of each recent day, week and month, and always the latest', () => {
  const at = (s: string) => new Date(`${s}T12:00:00Z`);
  const items = [
    '2026-11-21', '2026-11-20', '2026-11-19', '2026-11-18', '2026-11-17', '2026-11-16', '2026-11-15', '2026-11-14', '2026-11-13',
    '2026-11-06', '2026-10-30', '2026-10-15', '2026-09-30', '2026-03-01',
  ].map((d) => ({ name: d, at: at(d) }));
  const gone = toDelete(items, { daily: 3, weekly: 2, monthly: 3 });
  const kept = items.map((i) => i.name).filter((n) => !gone.includes(n));
  assert.ok(['2026-11-21', '2026-11-20', '2026-11-19'].every((n) => kept.includes(n)), 'last three days');
  assert.ok(kept.includes('2026-11-15') || kept.includes('2026-11-14'), 'the previous week is represented');
  assert.ok(kept.includes('2026-10-30') && kept.includes('2026-09-30'), 'older months are represented');
  assert.ok(gone.includes('2026-03-01'), 'very old backups go');
  assert.equal(toDelete([{ name: 'only', at: at('2020-01-01') }], { daily: 0, weekly: 0, monthly: 0 }).length, 0, 'the newest is never deleted');
});

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'jbk-'));
  const blobs = join(dir, 'blobs');
  await mkdir(join(blobs, 'ab'), { recursive: true });
  await writeFile(join(blobs, 'ab', 'file1'), 'first file');
  await writeFile(join(blobs, 'ab', 'half.tmp'), 'partial write');
  await writeFile(join(blobs, 'ab', 'other.tmp-4242'), 'partial write from a running process');
  const dest = join(dir, 'dest');
  let clock = new Date('2026-11-21T10:00:00Z');
  const restored: Buffer[] = [];
  const svc = new BackupService({
    dumpDatabase: async () => Buffer.from('FAKE-PG-DUMP'),
    testRestore: async (d) => { restored.push(d); return { tables: 12 }; },
    key: async () => key,
    blobDir: blobs,
    now: () => clock,
  });
  return { dir, dest, svc, restored, setClock: (d: string) => { clock = new Date(d); } };
}

test('run writes one encrypted file with the database and blobs (not temp files), and lists it', async () => {
  const { svc, dest } = await setup();
  const b = await svc.run(dest);
  assert.equal(b.name, 'jarvis-20261121-100000.jbk');
  assert.deepEqual((await svc.list(dest)).map((x) => x.name), [b.name]);
  assert.deepEqual((await readdir(dest)).filter((n) => n.endsWith('.tmp')), []);
  const { entries } = open(await readFile(join(dest, b.name)), key);
  assert.deepEqual(entries.map((e) => e.name), [DB_ENTRY, 'blobs/ab/file1']);
});

test('verify opens the backup and proves the dump restores; an empty restore is a failure', async () => {
  const { svc, dest, restored } = await setup();
  const b = await svc.run(dest);
  const v = await svc.verify(dest, b.name);
  assert.deepEqual([v.tables, v.blobs], [12, 1]);
  assert.equal(restored[0]!.toString(), 'FAKE-PG-DUMP');
  const empty = new BackupService({ dumpDatabase: async () => Buffer.from('x'), testRestore: async () => ({ tables: 0 }), key: async () => key });
  await assert.rejects(empty.verify(dest, b.name), /restored empty/);
  await assert.rejects(svc.verify(dest, '../../etc/passwd'), BackupError);
  await assert.rejects(svc.verify(dest, b.name, backupKeyFrom(Buffer.alloc(32, 1))), BackupError);
});

test('extract puts the database dump and blob files back, and refuses unsafe names', async () => {
  const { svc, dest, dir } = await setup();
  const b = await svc.run(dest);
  const out = await svc.extract(dest, b.name, join(dir, 'restored'));
  assert.equal(out.blobs, 1);
  assert.equal(await readFile(out.dumpPath, 'utf8'), 'FAKE-PG-DUMP');
  assert.equal(await readFile(join(dir, 'restored', 'blobs', 'ab', 'file1'), 'utf8'), 'first file');
  const evil = seal([{ name: 'blobs/../../escape', data: Buffer.from('x') }], key);
  await writeFile(join(dest, 'jarvis-20261122-100000.jbk'), evil);
  await assert.rejects(svc.extract(dest, 'jarvis-20261122-100000.jbk', join(dir, 'r2')), /unsafe/);
});

test('running over time applies retention, and isDue reflects the age of the newest backup', async () => {
  const { svc, dest, setClock } = await setup();
  for (const d of ['2026-11-01', '2026-11-02', '2026-11-03']) {
    setClock(`${d}T10:00:00Z`);
    await svc.run(dest, { daily: 2, weekly: 0, monthly: 0 });
  }
  assert.equal((await svc.list(dest)).length, 2);
  assert.equal(await isDue(svc, dest, new Date('2026-11-03T20:00:00Z')), false);
  assert.equal(await isDue(svc, dest, new Date('2026-11-05T10:00:00Z')), true);
  assert.equal(await isDue(svc, join(dest, 'nothing-here'), new Date()), true);
});
