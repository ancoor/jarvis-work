/**
 * Build a shareable installer for THIS machine's OS into ./installers/.
 *
 *   pnpm package                 Windows: NSIS .exe.  macOS: .dmg for this Mac's architecture.
 *   pnpm package --arch x64      macOS on Apple silicon only: also build the Intel .dmg
 *                                (needs: rustup target add x86_64-apple-darwin, and
 *                                JARVIS_SEA_NODE pointing at an official x64 Node binary).
 *
 * Output: installers/JARVIS-<version>-<os>-<arch>.<ext> and installers/SHA256SUMS.txt.
 * Installers cannot be cross-built (macOS needs a Mac, Windows needs Windows).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TARGETS, artifactName, findBundle, resolveTarget, sha256Hex, sumsText } from '../apps/desktop/scripts/release-name.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const desktop = join(root, 'apps', 'desktop');
const win = process.platform === 'win32';

function run(cmd, args, opts = {}) {
  console.log(`\n> ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: win && cmd === 'pnpm', ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (exit ${r.status ?? r.signal})`);
}

function main() {
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  const label = resolveTarget(process.argv.slice(2), process.platform, process.arch);
  const target = TARGETS[label];
  const hostTriple = execFileSync('rustc', ['--print', 'host-tuple']).toString().trim();
  const cross = target.triple !== hostTriple;
  const tripleArgs = cross ? ['--target', target.triple] : [];
  if (cross && !process.env.JARVIS_SEA_NODE) {
    throw new Error(`building ${label} on a ${hostTriple} machine needs JARVIS_SEA_NODE=<official Node binary for ${label}> (and: rustup target add ${target.triple})`);
  }
  console.log(`Packaging JARVIS ${version} for ${label}`);

  // 1. The API program (minified, one executable) for the target.
  run(process.execPath, [join(desktop, 'scripts', 'bundle-sidecar.mjs'), ...tripleArgs]);

  // 2. The desktop app and installer. Clear old output so exactly one fresh file is found.
  const bundleRoot = join(desktop, 'src-tauri', 'target', ...(cross ? [target.triple] : []), 'release', 'bundle');
  const bundleDir = join(bundleRoot, target.bundle);
  rmSync(bundleDir, { recursive: true, force: true });
  run('pnpm', ['--filter', '@jarvis/desktop', 'exec', 'tauri', 'build', '--bundles', target.bundle, ...tripleArgs], { cwd: root });

  // 3. Copy with the shareable name and write checksums for everything in installers/.
  const built = findBundle(bundleDir, target.ext);
  const outDir = join(root, 'installers');
  mkdirSync(outDir, { recursive: true });
  const dest = join(outDir, artifactName(version, label));
  copyFileSync(built, dest);
  const files = readdirSync(outDir)
    .filter((f) => /^JARVIS-.+\.(exe|dmg)$/.test(f))
    .map((f) => ({ file: f, sha256: sha256Hex(readFileSync(join(outDir, f))) }));
  writeFileSync(join(outDir, 'SHA256SUMS.txt'), sumsText(files));
  console.log(`\nInstaller: ${dest}\nChecksums: ${join(outDir, 'SHA256SUMS.txt')}`);
  console.log(win
    ? 'Windows shows a SmartScreen warning for this unsigned installer: More info, then Run anyway.'
    : 'The app is ad-hoc signed. On another Mac: open the .dmg, drag JARVIS to Applications, then System Settings > Privacy & Security > Open Anyway.');
}

try {
  main();
} catch (e) {
  console.error(`package: ${e.message}`);
  process.exit(1);
}
