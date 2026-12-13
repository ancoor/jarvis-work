/**
 * ResearchService (spec Module 11): question in, cited report out. Sources come from addresses the owner
 * gives and, when a search provider is set up, from web search. Everything fetched is untrusted data.
 */
import { fetchPage, ResearchError, type FetchDeps, type Page } from './fetch.ts';
import { buildPrompt, parseReport, type Report, type Source } from './report.ts';
import type { SearchPort } from './search.ts';

export interface StoredSource {
  id: string;
  url: string;
  title: string;
  /** First part of the page, enough to see what was read. */
  excerpt: string;
}

export interface StoredReport {
  id: string;
  question: string;
  report: Report;
  sources: StoredSource[];
  /** Addresses that could not be read, with the reason. */
  failures: { url: string; reason: string }[];
  modelId: string;
  createdAt: string;
}

export interface ResearchRepo {
  save(userId: string, r: Omit<StoredReport, 'id' | 'createdAt'>): Promise<StoredReport>;
  list(userId: string): Promise<Pick<StoredReport, 'id' | 'question' | 'createdAt'>[]>;
  get(userId: string, id: string): Promise<StoredReport | undefined>;
  remove(userId: string, id: string): Promise<boolean>;
}

export type Generate = (prompt: string, ctx: { userId: string }) => Promise<{ text: string; modelId: string } | undefined>;

export interface ResearchDeps {
  repo: ResearchRepo;
  generate: Generate;
  search?: SearchPort;
  /** Resolves the search port for one owner (for example from a key saved in Settings). Takes precedence over `search`. */
  searchFor?: (userId: string) => Promise<SearchPort | undefined>;
  fetchPage?: (url: string) => Promise<Page>;
  fetchDeps?: FetchDeps;
}

const MAX_URLS = 8;
const SEARCH_RESULTS = 6;
const TOTAL_CHARS = 40_000;
const PER_SOURCE_CHARS = 12_000;

export class ResearchService {
  readonly #d: ResearchDeps;
  constructor(deps: ResearchDeps) {
    this.#d = deps;
  }

  get canSearch(): boolean {
    return !!this.#d.search;
  }

  /** Whether web search is available for this owner. */
  async canSearchFor(userId: string): Promise<boolean> {
    return !!(await this.#searchPort(userId));
  }

  async #searchPort(userId: string): Promise<SearchPort | undefined> {
    return this.#d.searchFor ? this.#d.searchFor(userId) : this.#d.search;
  }

  async run(userId: string, input: { question: string; urls?: string[] }): Promise<StoredReport> {
    const question = input.question.trim();
    if (question.length < 5 || question.length > 500) throw new ResearchError('Ask a question between 5 and 500 characters.');
    const urls = [...new Set((input.urls ?? []).map((u) => u.trim()).filter(Boolean))];
    if (urls.length > MAX_URLS) throw new ResearchError(`Give at most ${MAX_URLS} web addresses.`);

    const failures: { url: string; reason: string }[] = [];
    const search = await this.#searchPort(userId);
    if (search) {
      try {
        for (const h of await search(question, SEARCH_RESULTS)) if (!urls.includes(h.url) && urls.length < MAX_URLS + SEARCH_RESULTS) urls.push(h.url);
      } catch (e) {
        failures.push({ url: 'web search', reason: e instanceof Error ? e.message : String(e) });
      }
    }
    if (urls.length === 0) throw new ResearchError(search ? 'The search found nothing to read. Try different words, or paste a web address.' : 'Paste at least one web address to read. Web search is not set up (it needs a search key).');

    const get = this.#d.fetchPage ?? ((u: string) => fetchPage(u, this.#d.fetchDeps));
    const settled = await Promise.allSettled(urls.map((u) => get(u)));
    const pages: Page[] = [];
    settled.forEach((r, i) => {
      if (r.status === 'fulfilled' && r.value.text.trim()) pages.push(r.value);
      else failures.push({ url: urls[i]!, reason: r.status === 'rejected' ? (r.reason instanceof Error ? r.reason.message : String(r.reason)) : 'The page had no readable text.' });
    });
    if (pages.length === 0) throw new ResearchError(`None of the pages could be read: ${failures.slice(0, 3).map((f) => `${f.url} (${f.reason})`).join('; ')}`, 422);

    const each = Math.min(PER_SOURCE_CHARS, Math.floor(TOTAL_CHARS / pages.length));
    const sources: Source[] = pages.map((p, i) => ({ id: `s${i + 1}`, url: p.url, title: p.title, text: p.text.slice(0, each) }));

    const out = await this.#d.generate(buildPrompt(question, sources), { userId });
    if (!out) throw new ResearchError('No AI model was available to write the report. Check AI Providers.', 503);
    const report = parseReport(out.text, sources);
    if (!report) throw new ResearchError('The model did not return a readable report. Try again, or try another model.', 502);

    return this.#d.repo.save(userId, {
      question,
      report,
      sources: sources.map((s) => ({ id: s.id, url: s.url, title: s.title, excerpt: s.text.slice(0, 300) })),
      failures,
      modelId: out.modelId,
    });
  }

  list(userId: string) {
    return this.#d.repo.list(userId);
  }

  async get(userId: string, id: string): Promise<StoredReport> {
    const r = await this.#d.repo.get(userId, id);
    if (!r) throw new ResearchError('No such report.', 404);
    return r;
  }

  async remove(userId: string, id: string): Promise<void> {
    if (!(await this.#d.repo.remove(userId, id))) throw new ResearchError('No such report.', 404);
  }
}
