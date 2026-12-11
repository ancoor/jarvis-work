/**
 * Fetching a web page for research. The owner (or a search result) supplies the address, and the
 * page body is untrusted: so the address is checked first (http/https only, no credentials, ordinary
 * ports, and never a private, loopback or link-local address, which would let a page aim JARVIS at
 * the owner's own network), redirects are re-checked at every hop, and the body is size-limited.
 *
 * Known limit: the name is resolved once for the check and again by fetch. A hostile DNS server could
 * answer differently the second time ("DNS rebinding"). Pinning the connection to the checked address
 * needs a custom dispatcher; recorded in the Phase 8 backlog.
 */
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export class ResearchError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'ResearchError';
    this.status = status;
  }
}

export function isPrivateAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number) as [number, number];
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (v === 6) {
    const x = ip.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(x);
    if (mapped) return isPrivateAddress(mapped[1]!);
    return x === '::' || x === '::1' || x.startsWith('fc') || x.startsWith('fd') || /^fe[89ab]/.test(x) || x.startsWith('ff');
  }
  return true; // not an address at all: refuse
}

export interface FetchDeps {
  fetch?: typeof fetch;
  /** Resolves a host name to its addresses. */
  lookup?: (host: string) => Promise<string[]>;
  maxBytes?: number;
  timeoutMs?: number;
}

export interface Page {
  url: string;
  title: string;
  text: string;
}

const defaultLookup = async (host: string): Promise<string[]> => (await dnsLookup(host, { all: true })).map((a) => a.address);

async function checkAddress(raw: string, lookup: (h: string) => Promise<string[]>): Promise<URL> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new ResearchError(`"${raw.slice(0, 80)}" is not a web address.`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new ResearchError('Only http and https addresses can be read.');
  if (u.username || u.password) throw new ResearchError('Addresses with a login in them are not allowed.');
  if (u.port && u.port !== '80' && u.port !== '443') throw new ResearchError('Only the standard web ports are allowed.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  let addrs: string[];
  try {
    addrs = isIP(host) ? [host] : await lookup(host);
  } catch {
    throw new ResearchError(`Could not find ${host}.`, 502);
  }
  if (addrs.length === 0 || addrs.some(isPrivateAddress)) throw new ResearchError(`${host} points at a private or local address, so it will not be read.`);
  return u;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"' };

export function htmlToText(html: string): { title: string; text: string } {
  const decode = (s: string) => s
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Math.min(Number(n), 0x10ffff)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(Math.min(parseInt(n, 16), 0x10ffff)))
    .replace(/&([a-z]+);/gi, (m, n: string) => ENTITIES[n.toLowerCase()] ?? m);
  const title = decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '').replace(/\s+/g, ' ').trim();
  const text = decode(
    html
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|noscript|svg|template|head|title)\b[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<\/?(p|div|br|li|ul|ol|h[1-6]|tr|table|section|article|header|footer|blockquote|pre)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t\f\v ]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { title, text };
}

async function readCapped(res: Response, max: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel();
      break; // keep what fits; a long page is truncated, not refused
    }
    chunks.push(value);
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(Buffer.concat(chunks));
}

export async function fetchPage(rawUrl: string, deps: FetchDeps = {}): Promise<Page> {
  const doFetch = deps.fetch ?? fetch;
  const lookup = deps.lookup ?? defaultLookup;
  const max = deps.maxBytes ?? 1_500_000;
  let url = rawUrl;
  for (let hop = 0; hop < 5; hop++) {
    const u = await checkAddress(url, lookup);
    const res = await doFetch(u, {
      redirect: 'manual',
      signal: AbortSignal.timeout(deps.timeoutMs ?? 15_000),
      headers: { 'user-agent': 'JARVIS-research/0.1 (personal assistant)', accept: 'text/html,text/plain,application/xhtml+xml' },
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) throw new ResearchError('The page redirected nowhere.', 502);
      url = new URL(loc, u).toString();
      continue;
    }
    if (!res.ok) throw new ResearchError(`${u.hostname} answered ${res.status}.`, 502);
    const type = (res.headers.get('content-type') ?? '').toLowerCase();
    if (!/^(text\/(html|plain)|application\/xhtml\+xml)/.test(type)) throw new ResearchError(`${u.hostname} sent ${type || 'an unknown type'}, which cannot be read as text.`, 415);
    const body = await readCapped(res, max);
    if (/html/.test(type)) {
      const { title, text } = htmlToText(body);
      return { url: u.toString(), title: title || u.hostname, text };
    }
    return { url: u.toString(), title: u.hostname, text: body.trim() };
  }
  throw new ResearchError('The page redirected too many times.', 502);
}
