/**
 * Bundles @jarvis/api into a single Node file, then wraps it as a platform
 * executable named jarvis-api-<target-triple>(.exe) in src-tauri/binaries/,
 * which Tauri's `externalBin` expects (name + '-$TARGET_TRIPLE' suffix).
 *
 * Node's Single Executable Applications (SEA) feature produces the binary with
 * no extra toolchain. Run from this package:  node scripts/bundle-sidecar.mjs
 *
 * Options:
 *   --target <rust triple>   build for that target (default: the host triple).
 *                            When it differs from the host, JARVIS_SEA_NODE must point
 *                            at an official Node binary for the target.
 *   JARVIS_SEA_NODE=<path>   official Node binary used as the SEA base.
 */
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { chmodSync, copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const out = join(here, '..', 'src-tauri', 'binaries');
const work = join(here, '..', '.sidecar-build');
mkdirSync(out, { recursive: true });
mkdirSync(work, { recursive: true });

const hostTriple = execFileSync('rustc', ['--print', 'host-tuple']).toString().trim();
const targetFlag = process.argv.indexOf('--target');
if (targetFlag >= 0 && !process.argv[targetFlag + 1]) throw new Error('--target needs a rust target triple');
const triple = targetFlag >= 0 ? process.argv[targetFlag + 1] : hostTriple;
const isWin = triple.includes('windows');
const isMac = triple.includes('apple-darwin');
if (triple !== hostTriple && !process.env.JARVIS_SEA_NODE) {
  throw new Error(`target ${triple} differs from host ${hostTriple}: set JARVIS_SEA_NODE to an official Node binary for the target`);
}
const exe = join(out, `jarvis-api-${triple}${isWin ? '.exe' : ''}`);

// 1. Bundle TypeScript entry to one CommonJS file. A SEA can only require
//    built-in modules, so everything (including pg, which is pure JS) is
//    bundled; only the optional native pg-native stays out.
const bundle = join(work, 'jarvis-api.cjs');
const entry = join(root, 'apps', 'api', 'src', 'sidecar-entry.ts');
const result = await build({
  entryPoints: [entry],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outfile: bundle,
  // Minified, no source maps: the shipped program is not plainly readable (not strong protection).
  minify: true,
  sourcemap: false,
  legalComments: 'none',
  external: ['pg-native'],
  banner: { js: '/* JARVIS API sidecar bundle */' },
  // `import.meta` is empty in a CommonJS bundle, so a bundled file that reads
  // import.meta.url at module scope (modules/database/src/migration-sets.ts does,
  // reached through the @jarvis/database barrel) throws the moment the sidecar
  // starts, and the shell can only report "JARVIS's engine stopped unexpectedly".
  // Everything collapses into one file here, so point import.meta.url at the entry
  // source: paths derived from it then resolve inside the repo as they do in dev.
  define: { 'import.meta.url': JSON.stringify(pathToFileURL(entry).href) },
});

// Guards the define above: if it ever stops covering a site, fail the build here
// rather than ship a sidecar that dies on startup.
const emptyImportMeta = result.warnings.filter((w) => w.id === 'empty-import-meta');
if (emptyImportMeta.length > 0) {
  for (const w of emptyImportMeta) {
    const at = w.location ? `${w.location.file}:${w.location.line}` : 'unknown location';
    console.error(`import.meta is empty in the CommonJS sidecar bundle: ${at}`);
  }
  throw new Error('the API sidecar bundle reads import.meta; it would crash on startup');
}

// 2. Node SEA: config → blob → copy node → inject blob.
const seaConfig = join(work, 'sea-config.json');
writeFileSync(seaConfig, JSON.stringify({ main: bundle, output: join(work, 'sea.blob'), disableExperimentalSEAWarning: true }));
execFileSync(process.execPath, ['--experimental-sea-config', seaConfig], { stdio: 'inherit' });
// The SEA base must be an official Node build. Homebrew's macOS node is a ~33 KB
// launcher linked against libnode.dylib, so it carries no sentinel fuse and
// postject fails with "Could not find the sentinel". Point JARVIS_SEA_NODE at an
// official build (nodejs.org tarball) of the same version when that happens.
const seaBase = process.env.JARVIS_SEA_NODE || process.execPath;
// copyFileSync keeps the source's mode, and Homebrew's node is mode 555, so a
// re-run could not overwrite `exe` and postject could not inject into it. Make
// the copy writable (and still executable) before injecting.
rmSync(exe, { force: true });
copyFileSync(seaBase, exe);
chmodSync(exe, 0o755);
// Injecting into a signed Mach-O invalidates its signature; drop it first and
// re-sign ad hoc afterwards (Apple Silicon kills unsigned code). codesign only
// exists on a macOS host.
const canSign = isMac && process.platform === 'darwin';
if (canSign) execFileSync('codesign', ['--remove-signature', exe], { stdio: 'inherit' });

// postject runs through node directly: `npx` is npx.cmd on Windows, which
// execFileSync cannot start without a shell.
const postject = createRequire(import.meta.url).resolve('postject/dist/cli.js');
const inject = [
  postject, exe, 'NODE_SEA_BLOB', join(work, 'sea.blob'),
  '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
];
if (isMac) inject.push('--macho-segment-name', 'NODE_SEA');
execFileSync(process.execPath, inject, { stdio: 'inherit' });
if (canSign) execFileSync('codesign', ['--sign', '-', '--force', exe], { stdio: 'inherit' });

rmSync(work, { recursive: true, force: true });
console.log(`sidecar: ${exe}`);
