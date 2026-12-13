/** Web search is a port so the provider can change. Brave's API is the first adapter (needs the owner's key). */
export interface SearchHit {
  url: string;
  title: string;
  snippet: string;
}
export type SearchPort = (query: string, count: number) => Promise<SearchHit[]>;

export function braveSearch(apiKey: string, doFetch: typeof fetch = fetch): SearchPort {
  return async (query, count) => {
    const u = new URL('https://api.search.brave.com/res/v1/web/search');
    u.searchParams.set('q', query);
    u.searchParams.set('count', String(Math.min(Math.max(count, 1), 10)));
    const res = await doFetch(u, { headers: { accept: 'application/json', 'x-subscription-token': apiKey }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`Search failed: Brave answered ${res.status}.`);
    const j = (await res.json()) as { web?: { results?: { url?: string; title?: string; description?: string }[] } };
    return (j.web?.results ?? []).filter((r) => r.url).map((r) => ({ url: r.url!, title: r.title ?? r.url!, snippet: r.description ?? '' }));
  };
}
