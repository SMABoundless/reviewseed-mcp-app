// Citation counts on PubMed and PubMed Central search results (2026-12-23):
// each record OpenAlex holds gets `citations`, its cited_by_count there. The
// twin of the website's citation-count effect; the wording, where a count is
// shown, is the shared citationsInWords (server/snowball.ts).
//
// One OpenAlex request for a page of up to 50 records. Counts are kept for an
// hour, so paging back and forth in the panel asks nothing new. A failure
// never fails the search: the records come back without counts and
// `citationsNote` says why. A snowballing's candidates are not passed through
// here; their counts come with the links.
import { openalexCitationCounts } from "./openalex.js";
import type { Article } from "./types.js";

const CACHE_MS = 60 * 60 * 1000;
const CACHE_MAX = 5000;
// id -> [count, or null when OpenAlex does not hold the record; when read]
const cache = new Map<string, [number | null, number]>();
/** For tests. */
export function clearCitationCache(): void { cache.clear(); }

const counted = (a: Article): boolean => (a.src === "pubmed" || a.src === "pmc") && /^(PMC)?\d+$/.test(a.pmid);

export async function withCitations<R extends { articles: Article[] }>(r: R): Promise<R & { citationsNote?: string }> {
  if (process.env.REVIEWSEED_CITATION_COUNTS === "off") return r;
  const now = Date.now();
  const fresh = (id: string): boolean => { const c = cache.get(id); return !!c && now - c[1] < CACHE_MS; };
  const want = [...new Set(r.articles.filter(counted).map(a => a.pmid))].filter(id => !fresh(id));
  let citationsNote: string | undefined;
  if (want.length > 0) {
    try {
      const counts = await openalexCitationCounts(want);
      for (const id of want) cache.set(id, [counts.get(id) ?? null, now]);
      // Oldest first out, when the cache is full
      while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
    } catch (e) {
      citationsNote = `Citation counts are not shown: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  const articles = r.articles.map(a => {
    const n = counted(a) && fresh(a.pmid) ? cache.get(a.pmid)![0] : null;
    return n === null ? a : { ...a, citations: n };
  });
  return citationsNote ? { ...r, articles, citationsNote } : { ...r, articles };
}
