import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AttachmentError, AttachmentService, MAX_BYTES, MAX_PER_TASK, MAX_STAGED, sniffImage, type AttachmentMeta, type AttachmentRepo, type StoredAttachment } from '../src/index.ts';

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4];
const b64 = (bytes: number[] | Uint8Array): string => Buffer.from(bytes).toString('base64');

function memRepo(): AttachmentRepo & { rows: (StoredAttachment & { userId: string })[] } {
  const rows: (StoredAttachment & { userId: string })[] = [];
  let n = 0;
  return {
    rows,
    add: async (u, a) => { const m: StoredAttachment & { userId: string } = { id: `a${++n}`, name: a.name, mime: a.mime, size: a.data.byteLength, createdAt: new Date(Date.UTC(2026, 10, 23, 0, 0, n)).toISOString(), data: a.data, userId: u, ...(a.taskId ? { taskId: a.taskId } : {}) }; rows.push(m); const { data: _d, userId: _u, ...meta } = m; return meta as AttachmentMeta; },
    list: async (u, t) => rows.filter((r) => r.userId === u && (t ? r.taskId === t : !r.taskId)).map(({ data: _d, userId: _u, ...m }) => m),
    get: async (u, id) => { const r = rows.find((x) => x.userId === u && x.id === id); return r ? { ...r } : undefined; },
    remove: async (u, id) => { const i = rows.findIndex((x) => x.userId === u && x.id === id); if (i < 0) return false; rows.splice(i, 1); return true; },
    purgeStaged: async (u, older) => { for (let i = rows.length - 1; i >= 0; i--) if (rows[i]!.userId === u && !rows[i]!.taskId && rows[i]!.createdAt < older) rows.splice(i, 1); },
  };
}

test('what is inside the file decides whether it is an image, not its name', () => {
  assert.equal(sniffImage(new Uint8Array(PNG)), 'image/png');
  assert.equal(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(sniffImage(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])), 'image/gif');
  assert.equal(sniffImage(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])), 'image/webp');
  assert.equal(sniffImage(new TextEncoder().encode('<script>alert(1)</script>')), undefined);
  assert.equal(sniffImage(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45])), undefined, 'a WAV is not a WebP');
});

test('an image is stored with the type found in the file; anything else, empty, oversized or malformed is refused with a plain message', async () => {
  const s = new AttachmentService(memRepo());
  const ok = await s.add('u', { name: ' Screen.png ', dataBase64: b64(PNG), taskId: 't1' });
  assert.deepEqual([ok.name, ok.mime, ok.size, ok.taskId], ['Screen.png', 'image/png', PNG.length, 't1']);
  await assert.rejects(s.add('u', { name: 'evil.png', dataBase64: b64(new TextEncoder().encode('#!/bin/sh\nrm -rf /')) }), (e: AttachmentError) => e.status === 415 && /Only PNG, JPEG, WebP and GIF/.test(e.message));
  await assert.rejects(s.add('u', { name: 'x', dataBase64: '' }), /Choose an image/);
  await assert.rejects(s.add('u', { name: 'x', dataBase64: 'not base64 !!' }), /not a valid image upload/);
  await assert.rejects(s.add('u', { name: 'x', dataBase64: b64(new Uint8Array(MAX_BYTES + 10).fill(1)) }), (e: AttachmentError) => e.status === 413);
  const big = new Uint8Array(MAX_BYTES); big.set(PNG);
  assert.equal((await s.add('u', { name: 'edge', dataBase64: b64(big), taskId: 't2' })).size, MAX_BYTES, 'exactly the limit is fine');
});

test('a task holds a few screenshots and staged uploads are capped; a task does not count another task\'s', async () => {
  const s = new AttachmentService(memRepo(), () => new Date('2026-11-23T01:00:00Z'));
  for (let i = 0; i < MAX_PER_TASK; i++) await s.add('u', { name: `s${i}`, dataBase64: b64(PNG), taskId: 't1' });
  await assert.rejects(s.add('u', { name: 'one more', dataBase64: b64(PNG), taskId: 't1' }), (e: AttachmentError) => e.status === 409 && /up to 6 screenshots/.test(e.message));
  assert.equal((await s.add('u', { name: 'other task', dataBase64: b64(PNG), taskId: 't2' })).taskId, 't2');
  for (let i = 0; i < MAX_STAGED; i++) await s.add('u', { name: `g${i}`, dataBase64: b64(PNG) });
  await assert.rejects(s.add('u', { name: 'too many', dataBase64: b64(PNG) }), /up to 12 screenshots at a time/);
});

test('staged uploads older than a day are cleaned up, and a staged upload is removed once a coding task has used it; a task\'s own screenshots stay', async () => {
  const repo = memRepo();
  let now = new Date('2026-11-23T10:00:00Z');
  const s = new AttachmentService(repo, () => now);
  const staged = await s.add('u', { name: 'old', dataBase64: b64(PNG) });
  const kept = await s.add('u', { name: 'task one', dataBase64: b64(PNG), taskId: 't1' });
  repo.rows.find((r) => r.id === staged.id)!.createdAt = '2026-11-20T00:00:00.000Z';
  repo.rows.find((r) => r.id === kept.id)!.createdAt = '2026-11-20T00:00:00.000Z';
  const fresh = await s.add('u', { name: 'fresh', dataBase64: b64(PNG) });
  assert.deepEqual((await s.list('u')).map((a) => a.name), ['fresh'], 'the old staged upload was purged');
  assert.deepEqual((await s.list('u', 't1')).map((a) => a.name), ['task one'], 'a task\'s screenshots are not purged by age');
  await s.consumeStaged('u', [fresh.id, kept.id]);
  assert.deepEqual([(await s.list('u')).length, (await s.list('u', 't1')).length], [0, 1]);
  now = new Date('2026-11-24T10:00:00Z');
});

test('files come back in the order asked; an unknown id is an error and not a silent gap; one owner cannot read another\'s', async () => {
  const s = new AttachmentService(memRepo());
  const a = await s.add('alice', { name: 'a.png', dataBase64: b64(PNG), taskId: 't1' });
  const b = await s.add('alice', { name: 'b.png', dataBase64: b64(PNG), taskId: 't1' });
  assert.deepEqual((await s.files('alice', [b.id, a.id])).map((f) => f.name), ['b.png', 'a.png']);
  assert.deepEqual((await s.taskFiles('alice', 't1')).map((f) => f.name), ['a.png', 'b.png']);
  await assert.rejects(s.files('alice', [a.id, 'nope']), /no longer available/);
  await assert.rejects(s.files('bob', [a.id]), /no longer available/);
  await assert.rejects(s.get('bob', a.id), (e: AttachmentError) => e.status === 404);
  await assert.rejects(s.remove('bob', a.id), (e: AttachmentError) => e.status === 404);
  await s.remove('alice', a.id);
  assert.deepEqual((await s.list('alice', 't1')).map((x) => x.name), ['b.png']);
});
