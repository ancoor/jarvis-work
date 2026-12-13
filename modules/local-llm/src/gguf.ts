/**
 * Reads just enough of a GGUF file's header to plan memory: layer count, KV heads and head size.
 * Only the metadata block is read (the first few MB), never the weights.
 */
import { open, stat } from 'node:fs/promises';
import type { ModelShape } from './vram.ts';

type Value = string | number | bigint | boolean | Value[];

class Reader {
  off = 0;
  readonly b: Buffer;
  constructor(b: Buffer) {
    this.b = b;
  }
  need(n: number): void {
    if (this.off + n > this.b.length) throw new RangeError('GGUF header is longer than the part we read');
  }
  u8(): number { this.need(1); return this.b[this.off++]!; }
  u32(): number { this.need(4); const v = this.b.readUInt32LE(this.off); this.off += 4; return v; }
  u64(): bigint { this.need(8); const v = this.b.readBigUInt64LE(this.off); this.off += 8; return v; }
  str(): string {
    const n = Number(this.u64());
    this.need(n);
    const s = this.b.toString('utf8', this.off, this.off + n);
    this.off += n;
    return s;
  }
  value(type: number): Value {
    switch (type) {
      case 0: return this.u8();
      case 1: { this.need(1); const v = this.b.readInt8(this.off); this.off += 1; return v; }
      case 2: { this.need(2); const v = this.b.readUInt16LE(this.off); this.off += 2; return v; }
      case 3: { this.need(2); const v = this.b.readInt16LE(this.off); this.off += 2; return v; }
      case 4: return this.u32();
      case 5: { this.need(4); const v = this.b.readInt32LE(this.off); this.off += 4; return v; }
      case 6: { this.need(4); const v = this.b.readFloatLE(this.off); this.off += 4; return v; }
      case 7: return this.u8() !== 0;
      case 8: return this.str();
      case 9: {
        const t = this.u32();
        const n = Number(this.u64());
        const out: Value[] = [];
        for (let k = 0; k < n; k++) out.push(this.value(t));
        return out;
      }
      case 10: return this.u64();
      case 11: { this.need(8); const v = this.b.readBigInt64LE(this.off); this.off += 8; return v; }
      case 12: { this.need(8); const v = this.b.readDoubleLE(this.off); this.off += 8; return v; }
      default: throw new Error(`Unknown GGUF value type ${type}`);
    }
  }
}

export function parseGgufMetadata(buf: Buffer): Record<string, Value> {
  if (buf.toString('ascii', 0, 4) !== 'GGUF') throw new Error('Not a GGUF file.');
  const r = new Reader(buf);
  r.off = 4;
  const version = r.u32();
  if (version < 2) throw new Error(`Unsupported GGUF version ${version}.`);
  r.u64(); // tensor count
  const count = Number(r.u64());
  const meta: Record<string, Value> = {};
  for (let i = 0; i < count; i++) {
    const key = r.str();
    meta[key] = r.value(r.u32());
  }
  return meta;
}

const num = (v: Value | undefined): number | undefined => (typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : undefined);

export function shapeFromMetadata(meta: Record<string, Value>, fileBytes: number): ModelShape {
  const arch = String(meta['general.architecture'] ?? '');
  const get = (k: string) => num(meta[`${arch}.${k}`]);
  const layers = get('block_count');
  const heads = get('attention.head_count');
  const kvHeads = get('attention.head_count_kv') ?? heads;
  const embed = get('embedding_length');
  const headDim = get('attention.key_length') ?? (embed && heads ? Math.floor(embed / heads) : undefined);
  if (!layers || !kvHeads || !headDim) throw new Error(`Could not read the model shape from its header (architecture "${arch}").`);
  return { fileBytes, layers, kvHeads, headDim };
}

export async function readModelShape(path: string): Promise<ModelShape> {
  const size = (await stat(path)).size;
  const fh = await open(path, 'r');
  try {
    for (const bytes of [2 * 1024 * 1024, 16 * 1024 * 1024]) {
      const buf = Buffer.alloc(Math.min(bytes, size));
      await fh.read(buf, 0, buf.length, 0);
      try {
        return shapeFromMetadata(parseGgufMetadata(buf), size);
      } catch (e) {
        if (!(e instanceof RangeError)) throw e; // header longer than what we read: try a bigger read
      }
    }
    throw new Error('GGUF header is unusually large.');
  } finally {
    await fh.close();
  }
}
