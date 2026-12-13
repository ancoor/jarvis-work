/**
 * A deliberately tiny Markdown subset for problem statements: paragraphs,
 * `- ` bullet lists, ``` code fences, `#` headings, **bold** and `code`.
 * Pure and returns data (never HTML), so the UI renders it as React elements
 * and nothing in a statement can inject markup.
 */
export type Inline = { kind: 'text'; text: string } | { kind: 'bold'; text: string } | { kind: 'code'; text: string };
export type Block =
  | { kind: 'heading'; inlines: Inline[] }
  | { kind: 'paragraph'; inlines: Inline[] }
  | { kind: 'list'; items: Inline[][] }
  | { kind: 'code'; text: string };

export function parseInline(s: string): Inline[] {
  const out: Inline[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  for (const m of s.matchAll(re)) {
    if (m.index > last) out.push({ kind: 'text', text: s.slice(last, m.index) });
    const tok = m[0];
    out.push(tok.startsWith('**') ? { kind: 'bold', text: tok.slice(2, -2) } : { kind: 'code', text: tok.slice(1, -1) });
    last = m.index + tok.length;
  }
  if (last < s.length) out.push({ kind: 'text', text: s.slice(last) });
  return out;
}

export function parseMarkdown(src: string): Block[] {
  const blocks: Block[] = [];
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  let para: string[] = [];
  let list: Inline[][] | null = null;
  const flush = () => {
    if (para.length) blocks.push({ kind: 'paragraph', inlines: parseInline(para.join(' ')) });
    if (list) blocks.push({ kind: 'list', items: list });
    para = [];
    list = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith('```')) {
      flush();
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i]!.startsWith('```'); i++) body.push(lines[i]!);
      blocks.push({ kind: 'code', text: body.join('\n') });
    } else if (!line.trim()) {
      flush();
    } else if (/^#{1,6}\s/.test(line)) {
      flush();
      blocks.push({ kind: 'heading', inlines: parseInline(line.replace(/^#{1,6}\s+/, '')) });
    } else if (/^[-*]\s+/.test(line)) {
      if (para.length) {
        blocks.push({ kind: 'paragraph', inlines: parseInline(para.join(' ')) });
        para = [];
      }
      (list ??= []).push(parseInline(line.replace(/^[-*]\s+/, '')));
    } else {
      if (list) {
        blocks.push({ kind: 'list', items: list });
        list = null;
      }
      para.push(line.trim());
    }
  }
  flush();
  return blocks;
}
