import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXPORT_TABLES, conversationMarkdown, exportAll } from '../src/index.ts';

const rows: Record<string, Record<string, unknown>[]> = {
  conversations: [{ id: 'c1234567-aaaa', title: 'Trip: plan/ideas?', created_at: '2026-11-20T10:00:00Z' }],
  conversation_messages: [
    { conversation_id: 'c1234567-aaaa', role: 'assistant', content: [{ type: 'text', text: 'Book the train.' }], created_at: '2026-11-20T10:00:05Z' },
    { conversation_id: 'c1234567-aaaa', role: 'user', content: [{ type: 'text', text: 'Where should we go?' }, { type: 'image' }], created_at: '2026-11-20T10:00:01Z' },
  ],
  extra_notes: [{ name: 'first', text: '**Approach** hash map' }],
  files: [
    { filename: 'taxes 2025.pdf', blob_hash: 'h1' },
    { filename: 'taxes 2025.pdf', blob_hash: 'h2' },
    { filename: 'lost.txt', blob_hash: 'gone' },
  ],
  tasks: [{ title: 'Pay rent' }],
};
const extras = {
  tables: ['extra_notes'],
  extras: [{
    folder: 'extra', readme: 'extra/          notes added by a plug-in',
    write: async (data: Readonly<Record<string, readonly Record<string, unknown>[]>>, dir: string) => { let n = 0; for (const r of data['extra_notes'] ?? []) { await writeFile(join(dir, `${String(r['name'])}.md`), `# ${String(r['name'])}

${String(r['text'])}
`); n++; } return n; },
  }],
};
const source = {
  rows: async (t: string) => rows[t] ?? [],
  blob: async (h: string) => (h === 'gone' ? undefined : new Uint8Array(Buffer.from(`bytes of ${h}`))),
};

test('exports JSON per table, Markdown conversations and a plug-in folder, and original files, without secret tables', async () => {
  const dest = await mkdtemp(join(tmpdir(), 'jexp-'));
  const r = await exportAll(source, dest, new Date('2026-11-21T10:00:00Z'), extras);
  assert.equal(r.conversations, 1);
  assert.equal(r.notes, 1);
  assert.equal(r.files, 2);
  assert.deepEqual(r.missingFiles, ['lost.txt']);
  assert.equal(r.tables['tasks'], 1);
  assert.match(r.folder, /jarvis-export-20261121-100000$/);

  assert.deepEqual(JSON.parse(await readFile(join(r.folder, 'data', 'tasks.json'), 'utf8')), [{ title: 'Pay rent' }]);
  const [convFile] = await readdir(join(r.folder, 'conversations'));
  assert.match(convFile!, /^2026-11-20 Trip plan ideas \(c1234567\)\.md$/, 'unsafe characters are removed from file names');
  const md = await readFile(join(r.folder, 'conversations', convFile!), 'utf8');
  assert.ok(md.indexOf('Where should we go?') < md.indexOf('Book the train.'), 'messages are in time order');
  assert.match(md, /\*\*You:\*\*[\s\S]*\[image\]/);
  assert.equal(await readFile(join(r.folder, 'extra', 'first.md'), 'utf8'), '# first' + String.fromCharCode(10, 10) + '**Approach** hash map' + String.fromCharCode(10));
  assert.match(await readFile(join(r.folder, 'README.txt'), 'utf8'), /extra\/ +notes added by a plug-in/);
  assert.equal(r.tables['extra_notes'], 1);
  assert.deepEqual((await readdir(join(r.folder, 'files'))).sort(), ['2-taxes 2025.pdf', 'taxes 2025.pdf']);
  assert.match(await readFile(join(r.folder, 'README.txt'), 'utf8'), /not encrypted/);
});

test('secret-bearing tables are never in the export list', () => {
  for (const t of EXPORT_TABLES) assert.ok(!/secret|credential|oauth|token|key/.test(t), t);
  assert.ok(!EXPORT_TABLES.includes('provider_connection_credentials' as never));
});

test('conversationMarkdown handles an untitled conversation and non-text content', () => {
  const md = conversationMarkdown({ created_at: 'x' }, [{ role: 'user', content: 'plain string' }]);
  assert.match(md, /^# Untitled conversation/);
  assert.match(md, /plain string/);
});

test('without a plug-in nothing extra is exported and no notes folder is made', async () => {
  const dest = await mkdtemp(join(tmpdir(), 'jexp-'));
  const r = await exportAll(source, dest, new Date('2026-11-21T10:00:00Z'));
  assert.equal(r.notes, 0);
  assert.equal(r.tables['extra_notes'], undefined);
  assert.deepEqual((await readdir(r.folder)).sort(), ['README.txt', 'conversations', 'data', 'files']);
});
