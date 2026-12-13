import { test } from 'node:test';
import assert from 'node:assert/strict';
import { artifactName, hostLabel, resolveTarget, sha256Hex, sumsText } from '../scripts/release-name.mjs';

test('artifact names per target', () => {
  assert.equal(artifactName('0.1.0', 'windows-x64'), 'JARVIS-0.1.0-windows-x64.exe');
  assert.equal(artifactName('0.1.0', 'macos-x64'), 'JARVIS-0.1.0-macos-x64.dmg');
  assert.equal(artifactName('0.1.0', 'macos-arm64'), 'JARVIS-0.1.0-macos-arm64.dmg');
  assert.throws(() => artifactName('0.1.0', 'linux-x64'), /unknown target/);
});

test('host label', () => {
  assert.equal(hostLabel('win32', 'x64'), 'windows-x64');
  assert.equal(hostLabel('darwin', 'arm64'), 'macos-arm64');
  assert.equal(hostLabel('darwin', 'x64'), 'macos-x64');
  assert.throws(() => hostLabel('linux', 'x64'), /unsupported machine/);
  assert.throws(() => hostLabel('win32', 'arm64'), /unsupported machine/);
});

test('argument parsing', () => {
  assert.equal(resolveTarget([], 'darwin', 'arm64'), 'macos-arm64');
  assert.equal(resolveTarget(['--arch', 'x64'], 'darwin', 'arm64'), 'macos-x64');
  assert.equal(resolveTarget(['--arch=arm64'], 'darwin', 'arm64'), 'macos-arm64');
  assert.equal(resolveTarget(['--arch', 'x64'], 'win32', 'x64'), 'windows-x64');
  assert.throws(() => resolveTarget(['--arch', 'arm64'], 'win32', 'x64'), /only supported on macOS/);
  assert.throws(() => resolveTarget(['--arch', 'ia32'], 'darwin', 'x64'), /x64 or arm64/);
  assert.throws(() => resolveTarget(['--deb'], 'darwin', 'x64'), /unknown option/);
});

test('sha256 and sums text', () => {
  assert.equal(sha256Hex(Buffer.from('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  const text = sumsText([
    { file: 'b.dmg', sha256: '22' },
    { file: 'a.exe', sha256: '11' },
  ]);
  assert.equal(text, '11  a.exe\n22  b.dmg\n');
});
