/** Reuse models Ollama already downloaded: its blobs are plain GGUF files, so llama.cpp can load them. */
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export async function resolveOllamaModel(name: string, modelsDir = join(homedir(), '.ollama', 'models')): Promise<string> {
  const [repo, tag = 'latest'] = name.split(':') as [string, string?];
  const manifest = JSON.parse(await readFile(join(modelsDir, 'manifests', 'registry.ollama.ai', 'library', repo, tag), 'utf8')) as { layers: { mediaType: string; digest: string }[] };
  const layer = manifest.layers.find((l) => l.mediaType === 'application/vnd.ollama.image.model');
  if (!layer) throw new Error(`Ollama model ${name} has no model file.`);
  return join(modelsDir, 'blobs', layer.digest.replace(':', '-'));
}

/** Ask Ollama to drop every model it has in memory, so two engines never share a small GPU. */
export async function unloadOllama(base = 'http://127.0.0.1:11434', f: typeof fetch = fetch): Promise<string[]> {
  try {
    const ps = (await (await f(`${base}/api/ps`)).json()) as { models?: { name: string }[] };
    const names = (ps.models ?? []).map((m) => m.name);
    await Promise.all(names.map((model) => f(`${base}/api/generate`, { method: 'POST', body: JSON.stringify({ model, keep_alive: 0 }) })));
    return names;
  } catch {
    return []; // Ollama is not running: nothing to unload
  }
}
