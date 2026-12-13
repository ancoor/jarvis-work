/**
 * Structure-aware document chunking (spec Module 16 → Module 05 retrieval).
 * Splits on blank-line paragraph boundaries, keeps a heading with the block that
 * follows it, packs blocks greedily up to a token budget, hard-splits any single
 * block that exceeds it, and carries a token overlap between chunks for context.
 */
export interface Chunk {
  index: number;
  text: string;
  tokens: number;
  charStart: number;
}

export interface ChunkOptions {
  countTokens: (text: string) => number;
  /** Max tokens per chunk. */
  maxTokens: number;
  /** Tokens of overlap carried from the end of one chunk to the next. Default 0. */
  overlapTokens?: number;
}

interface Block {
  text: string;
  charStart: number;
  isHeading: boolean;
}

export function chunkText(text: string, options: ChunkOptions): Chunk[] {
  if (text.trim() === '') return [];
  const blocks = splitBlocks(text);
  const merged = attachHeadings(blocks);

  const maxTokens = options.maxTokens;
  const overlap = Math.min(options.overlapTokens ?? 0, Math.floor(maxTokens / 2));
  const count = options.countTokens;

  const chunks: Chunk[] = [];
  let current: string[] = [];
  let currentTokens = 0;
  let currentStart = merged[0]?.charStart ?? 0;

  const flush = () => {
    if (current.length === 0) return;
    const body = current.join('\n\n');
    chunks.push({ index: chunks.length, text: body, tokens: count(body), charStart: currentStart });
    // Seed the next chunk with an overlap tail (word-based approximation).
    if (overlap > 0) {
      const tail = takeTailTokens(body, overlap, count);
      current = tail ? [tail] : [];
      currentTokens = tail ? count(tail) : 0;
    } else {
      current = [];
      currentTokens = 0;
    }
  };

  for (const block of merged) {
    const blockTokens = count(block.text);
    if (blockTokens > maxTokens) {
      // Block alone exceeds budget: flush, then hard-split it by words.
      flush();
      for (const piece of hardSplit(block.text, maxTokens - (overlap > 0 ? overlap : 0), count)) {
        if (current.length > 0) {
          current.push(piece.text); // keep the overlap tail flush() seeded
        } else {
          current = [piece.text];
          currentStart = block.charStart + piece.charOffset;
        }
        flush();
      }
      continue;
    }
    if (currentTokens + blockTokens > maxTokens && current.length > 0) {
      flush();
      currentStart = block.charStart;
    }
    if (current.length === 0) currentStart = block.charStart;
    current.push(block.text);
    currentTokens += blockTokens;
  }
  // Final flush without seeding overlap.
  if (current.length > 0) {
    const body = current.join('\n\n');
    // Avoid emitting a chunk that is only the carried-over overlap of the previous one.
    const isOnlyOverlap = chunks.length > 0 && overlap > 0 && count(body) <= overlap && chunks[chunks.length - 1]!.text.includes(body);
    if (!isOnlyOverlap) chunks.push({ index: chunks.length, text: body, tokens: count(body), charStart: currentStart });
  }
  return chunks;
}

function splitBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  const re = /\n\s*\n/g;
  let last = 0;
  let m: RegExpExecArray | null;
  const push = (raw: string, start: number) => {
    const t = raw.trim();
    if (t !== '') blocks.push({ text: t, charStart: start, isHeading: /^#{1,6}\s/.test(t) || /^.{0,80}$/.test(t) && t === t.trimEnd() && /^#{1,6}\s/.test(t) });
  };
  while ((m = re.exec(text)) !== null) {
    push(text.slice(last, m.index), last);
    last = m.index + m[0].length;
  }
  push(text.slice(last), last);
  // Recompute isHeading cleanly.
  for (const b of blocks) b.isHeading = /^#{1,6}\s/.test(b.text);
  return blocks;
}

/** Merge a heading-only block into the following block so they chunk together. */
function attachHeadings(blocks: Block[]): Block[] {
  const out: Block[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]!;
    if (b.isHeading && i + 1 < blocks.length) {
      const next = blocks[i + 1]!;
      out.push({ text: `${b.text}\n${next.text}`, charStart: b.charStart, isHeading: false });
      i++;
    } else {
      out.push(b);
    }
  }
  return out;
}

function hardSplit(text: string, maxTokens: number, count: (s: string) => number): { text: string; charOffset: number }[] {
  const words = text.split(/\s+/);
  const pieces: { text: string; charOffset: number }[] = [];
  let buf: string[] = [];
  let offset = 0;
  let consumed = 0; // chars consumed up to the start of buf
  for (const w of words) {
    buf.push(w);
    if (count(buf.join(' ')) >= maxTokens) {
      const t = buf.join(' ');
      pieces.push({ text: t, charOffset: offset });
      consumed += t.length + 1;
      offset = consumed;
      buf = [];
    }
  }
  if (buf.length > 0) pieces.push({ text: buf.join(' '), charOffset: offset });
  return pieces;
}

function takeTailTokens(text: string, tokens: number, count: (s: string) => number): string {
  const words = text.split(/\s+/);
  let n = 0;
  const tail: string[] = [];
  for (let i = words.length - 1; i >= 0 && n < tokens; i--) {
    tail.unshift(words[i]!);
    n = count(tail.join(' '));
  }
  return tail.join(' ');
}
