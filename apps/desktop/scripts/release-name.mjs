/**
 * Pure helpers for scripts/package.mjs: installer naming, checksums, bundle lookup,
 * argument parsing. No side effects at import time, so node tests can load it.
 *
 * Installer name: JARVIS-<version>-<os>-<arch>.<ext>, for example JARVIS-0.1.0-windows-x64.exe.
 * The version always comes from the root package.json.
 */
import { createHash } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** The supported targets (Windows x64, macOS Intel and Apple silicon). */
export const TARGETS = {
  'windows-x64': { ext: 'exe', bundle: 'nsis', triple: 'x86_64-pc-windows-msvc' },
  'macos-x64': { ext: 'dmg', bundle: 'dmg', triple: 'x86_64-apple-darwin' },
  'macos-arm64': { ext: 'dmg', bundle: 'dmg', triple: 'aarch64-apple-darwin' },
};

export function artifactName(version, label) {
  const target = TARGETS[label];
  if (!target) throw new Error(`unknown target "${label}" (expected one of ${Object.keys(TARGETS).join(', ')})`);
  return `JARVIS-${version}-${label}.${target.ext}`;
}

/** Label for a Node platform/arch pair, e.g. ('win32','x64') -> 'windows-x64'. Throws when unsupported. */
export function hostLabel(platform, arch) {
  const os = { win32: 'windows', darwin: 'macos' }[platform];
  const a = { x64: 'x64', arm64: 'arm64' }[arch];
  const label = os && a ? `${os}-${a}` : undefined;
  if (!label || !TARGETS[label]) throw new Error(`unsupported machine ${platform}/${arch}: JARVIS installers are for Windows x64 and macOS`);
  return label;
}

/**
 * Parse `pnpm package` arguments. Only option: --arch x64|arm64 (macOS only; x64 on an
 * Apple silicon Mac cross-builds through the x86_64-apple-darwin Rust target).
 * Returns the target label to build.
 */
export function resolveTarget(argv, platform, arch) {
  let wanted;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--arch') {
      wanted = argv[++i];
      if (wanted !== 'x64' && wanted !== 'arm64') throw new Error('--arch needs x64 or arm64');
    } else if (argv[i].startsWith('--arch=')) {
      wanted = argv[i].slice(7);
      if (wanted !== 'x64' && wanted !== 'arm64') throw new Error('--arch needs x64 or arm64');
    } else {
      throw new Error(`unknown option "${argv[i]}" (only --arch x64|arm64 is supported)`);
    }
  }
  const host = hostLabel(platform, arch);
  if (!wanted || host.endsWith(`-${wanted}`)) return host;
  if (platform !== 'darwin') throw new Error(`--arch ${wanted} is only supported on macOS; this machine builds ${host}`);
  return `macos-${wanted}`;
}

export function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

/** One line per file in `sha256sum` format ("<hex>  <name>"), sorted by name. */
export function sumsText(files) {
  return (
    [...files]
      .sort((a, b) => a.file.localeCompare(b.file))
      .map((f) => `${f.sha256}  ${f.file}`)
      .join('\n') + '\n'
  );
}

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

/** The one file with this extension under dir (the fresh bundle output). */
export function findBundle(dir, ext) {
  const hits = walk(dir).filter((p) => p.toLowerCase().endsWith(`.${ext}`));
  if (hits.length !== 1) throw new Error(`expected exactly one .${ext} under ${dir}, found ${hits.length}`);
  return hits[0];
}
