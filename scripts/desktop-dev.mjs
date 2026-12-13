/**
 * `pnpm desktop:dev`: run the desktop app in dev with the repo .env loaded
 * (database URL, Ollama, etc.). Run via `node --env-file-if-exists=.env`, so
 * the variables are in this process's environment and the shell, API and ML
 * sidecar inherit them. Per-run values the shell mints itself are dropped.
 */
import { spawn } from 'node:child_process';

const env = { ...process.env };
for (const k of ['JARVIS_API_PORT', 'JARVIS_API_TOKEN', 'JARVIS_SIDECAR_URL', 'JARVIS_SIDECAR_TOKEN', 'JARVIS_SIDECAR_PORT']) delete env[k];

const child = spawn('pnpm', ['--filter', '@jarvis/desktop', 'dev'], { stdio: 'inherit', env, shell: process.platform === 'win32' });
child.on('exit', (code) => { process.exitCode = code ?? 0; });
