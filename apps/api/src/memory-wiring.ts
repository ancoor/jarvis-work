/**
 * Optional memory + file wiring for the backend (spec Module 05, 16). Built only
 * when a local embedder (llama.cpp, started on demand) is available; file support additionally needs
 * the parse sidecar. When absent, chat and the file routes degrade gracefully.
 * Embeddings are local in every mode, so enabling this never changes the AI mode.
 */
import { MemoryExtractor, MemoryService, type Embedder, type MemoryCategoryDef } from '@jarvis/memory';
import { FileService, FileSystemBlobStore, SidecarParser } from '@jarvis/files';
import { scopedFileRepo, scopedMemoryRepo, type Database } from '@jarvis/database';
import type { GenerateFor } from './ai-call.ts';
import { MemoryChat } from './memory-chat.ts';
import type { ChatMemory, Files, Services } from './services.ts';

export interface MemoryWiringEnv {
  /** The local embedder. Without it memory and file search are off. */
  embedder?: Embedder;
  sidecarUrl?: string;
  sidecarToken?: string;
  blobDir?: string;
}

export interface MemoryWiring {
  memory?: ChatMemory;
  files?: Files;
}

export function buildMemoryWiring(opts: {
  env: MemoryWiringEnv;
  db: Database;
  generateFor: GenerateFor;
  /** Categories a feature plug-in adds to what memory keeps. */
  categories?: readonly MemoryCategoryDef[];
}): MemoryWiring {
  const { env } = opts;
  if (!env.embedder) return {};

  const embedder = env.embedder;
  const memoryService = new MemoryService({ repo: scopedMemoryRepo(opts.db), embedder, ...(opts.categories?.length ? { categoryWeights: Object.fromEntries(opts.categories.map((c) => [c.id, c.weight])) } : {}) });

  // Extraction's model call is routed per the turn's workspace, so it respects
  // that workspace's mode and budget (spec 5.9) and never forces a cloud call.
  const extractor = new MemoryExtractor({
    memory: memoryService,
    ...(opts.categories?.length ? { extraCategories: opts.categories } : {}),
    generate: async ({ prompt, outputSchema, userId, workspaceId }) => {
      const result = await opts.generateFor('memory', { userId, workspaceId }, { system: 'Extract durable memories as JSON.', messages: [{ role: 'user', content: prompt }], outputSchema, maxOutputTokens: 1024 });
      return { structured: result.kind === 'ok' ? result.structured ?? { memories: [] } : { memories: [] } };
    },
  });

  const result: MemoryWiring = { memory: new MemoryChat({ memory: memoryService, extractor }) };

  if (env.sidecarUrl) {
    const parser = new SidecarParser({ baseUrl: env.sidecarUrl, ...(env.sidecarToken ? { token: env.sidecarToken } : {}) });
    const blobs = new FileSystemBlobStore(env.blobDir ?? './data/blobs');
    result.files = new FileService({ repo: scopedFileRepo(opts.db), blobs, embedder, parser });
  }

  return result;
}
