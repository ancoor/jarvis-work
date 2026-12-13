/**
 * Entry for the bundled desktop sidecar (apps/desktop/scripts/bundle-sidecar.mjs).
 * No top-level await, so it bundles to CommonJS for a Node single executable.
 */
import { start } from './server.ts';

start().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
