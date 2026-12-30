// OpenAlex, used for one thing: the citation links between PubMed records.
// ReviewSeed has no citation data of its own, and PubMed's own links are
// thin (about half of what OpenAlex holds, and often no reference list).
//
// This is ReviewSeed's own adapter. It does not depend on any other MCP
// server being installed.
//
// Cost and limits, as measured in December 2026:
//   - A list request costs $0.0001. Without a key the day's allowance is
//     $0.10, shared by everyone on the same IP address; a free key has $1.
//   - An optional OPENALEX_API_KEY in the environment gives this install its
//     own allowance. Unset, requests go without one.
//   - Lists leave out retracted and withdrawn works unless include_pulled is
//     passed. It is passed here: ReviewSeed flags those records itself, and a
//     retracted paper that cites the seeds is something a reviewer should see.
import { createLimiter, paceMs } from "./rate-limit.js";
import { fetchUpstream, UpstreamTimeoutError, type Reply } from "./upstream.js";
import type { CitingOrder, Direction, Link, SeedLinks } from "./snowball.js";

const OPENALEX_BASE = "https://api.openalex.org";
const OPENALEX_API_KEY = (typeof process !== "undefined" ? process.env?.OPENALEX_API_KEY?.trim() : "") || "";
// OpenAlex allows 10 requests a second; this stays well under it.
const limit = createLimiter(paceMs(150));

/** Works a page; the most OpenAlex gives. */
export const OPENALEX_PAGE = 200;
/** Seeds whose links can be asked for in one filter. */
const SEEDS_PER_FILTER = 50;
/** Numbered pages stop at 10,000 results. */
const MAX_PAGES = 50;

const KEY_HINT = OPENALEX_API_KEY
  ? ""
  : " No OPENALEX_API_KEY is set, so requests share one small daily allowance with everyone on this IP address. A free key has its own: get one at https://openalex.org/settings/api-key and set OPENALEX_API_KEY in this server's environment.";

interface OpenAlexWork {
  id: string;
  ids?: { pmid?: string; pmcid?: string };
  title?: string | null;
  publication_year?: number | null;
  cited_by_count?: number;
  referenced_works?: string[];
}
interface OpenAlexList {
  meta?: { count?: number };
  results?: OpenAlexWork[];
}

const shortId = (id: string): string => id.slice(id.lastIndexOf("/") + 1);
const pmidOf = (w: OpenAlexWork): string => (w.ids?.pmid ?? "").match(/(\d+)\s*$/)?.[1] ?? "";
// OpenAlex gives a PMCID as a link ending in its digits, without the letters
const pmcidOf = (w: OpenAlexWork): string => {
  const digits = (w.ids?.pmcid ?? "").match(/(\d+)\/?\s*$/)?.[1];
  return digits ? `PMC${digits}` : "";
};
/** A seed given as a PubMed Central record: PMC and digits. */
export const isPmcid = (id: string): boolean => /^PMC\d+$/.test(id);

// What OpenAlex last said is left of the day's allowance, from any reply.
// Citation counts stop below CITATION_COUNT_RESERVE_USD (see openalexCitationCounts).
let remainingUsd = Infinity;
function noteAllowance(r: Reply): void {
  const left = Number.parseFloat(r.headers.get("x-ratelimit-remaining-usd") ?? "");
  if (Number.isFinite(left)) remainingUsd = left;
}
/** For tests: forget the allowance last reported. */
export function resetOpenalexAllowance(): void { remainingUsd = Infinity; }

async function openalexList(query: string, attempt = 0): Promise<OpenAlexList> {
  await limit();
  const url = `${OPENALEX_BASE}/works?${query}&include_pulled=true${OPENALEX_API_KEY ? `&api_key=${encodeURIComponent(OPENALEX_API_KEY)}` : ""}`;
  let r: Reply;
  try {
    r = await fetchUpstream("OpenAlex", url);
  } catch (err) {
    if (attempt < 1 && !(err instanceof UpstreamTimeoutError)) {
      await new Promise(res => setTimeout(res, 600));
      return openalexList(query, attempt + 1);
    }
    throw err;
  }
  noteAllowance(r);
  if (r.ok) return (await r.json()) as OpenAlexList;

  const remaining = Number.parseFloat(r.headers.get("x-ratelimit-remaining-usd") ?? "");
  const spent = Number.isFinite(remaining) && remaining <= 0;
  if (r.status === 429 && spent) throw new Error(`OpenAlex's daily allowance is used up; it resets at midnight UTC.${KEY_HINT}`);
  if (r.status === 429 && attempt < 1) {
    await new Promise(res => setTimeout(res, 1000));
    return openalexList(query, attempt + 1);
  }
  if (r.status === 429) throw new Error(`OpenAlex is refusing requests for now (HTTP 429): too many at once, or the daily allowance is used up.${KEY_HINT}`);
  if (r.status === 401 || r.status === 403) throw new Error(`OpenAlex refused the request (HTTP ${r.status}). If OPENALEX_API_KEY is set, check that it is valid.`);
  // A gateway timeout or other server error is usually over in a moment (seen
  // live on 2026-12-14: one 504 among slow replies), and a snowballing is
  // several requests, so one failure should not throw the rest away
  if (r.status >= 500 && attempt < 1) {
    await new Promise(res => setTimeout(res, 1500));
    return openalexList(query, attempt + 1);
  }
  if (r.status >= 500) throw new Error(`OpenAlex is having trouble at the moment (HTTP ${r.status}), so the citation links could not be read. Try again in a minute.`);
  throw new Error(`OpenAlex request failed (HTTP ${r.status}).`);
}

/** Every page of a list, up to `max` works. Returns the works read and how many there are in all. */
async function readAll(filter: string, extra: string, max: number): Promise<{ works: OpenAlexWork[]; count: number }> {
  const works: OpenAlexWork[] = [];
  let count = 0;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const r = await openalexList(`filter=${filter}&per_page=${OPENALEX_PAGE}&page=${page}&select=id,ids,cited_by_count${extra}`);
    count = r.meta?.count ?? 0;
    works.push(...(r.results ?? []));
    // A short page is the last one, whatever the count says
    if ((r.results?.length ?? 0) < OPENALEX_PAGE || works.length >= Math.min(count, max)) break;
  }
  return { works: works.slice(0, max), count };
}

export interface SnowballSeed {
  /** The seed's number, from 1, in the order given */
  n: number;
  /** The seed as given: a PMID, or a PMCID (PMC and digits) for a PubMed Central record */
  pmid: string;
  /** False when OpenAlex has no record for this PMID */
  found: boolean;
  title: string;
  year: number | null;
  /** Works in its reference list, as OpenAlex holds it; null when not found */
  references: number | null;
  /** Of those, the ones with a PubMed record; null when not read */
  referencesInPubmed: number | null;
  /** PubMed-indexed works citing it; null when not read */
  citing: number | null;
  /** True when it has more citing works than were read */
  cut: boolean;
}

export interface SnowballLinks {
  seeds: SnowballSeed[];
  /** One entry per seed, in the same order; null for a seed OpenAlex does not hold */
  read: (SeedLinks | null)[];
  /** Works in the seeds' reference lists with no PubMed record, counted once each */
  backwardNotInPubmed: number;
  /**
   * The PMIDs of the seeds given by PMCID, as OpenAlex holds them, so a seed
   * is never listed as a candidate under its other id
   */
  seedPmids: string[];
  /** List requests made */
  requests: number;
}

/**
 * The citation links of up to 50 records, read from OpenAlex. A seed is a
 * PMID, or a PMCID for a PubMed Central record (OpenAlex finds those by
 * PMCID as readily as by PMID: 60 of 60 in a test on 2026-12-19, one of them
 * with no PMID at all).
 *
 * Backward links come from each seed's own reference list, so they cost one
 * request for every 200 cited works across all the seeds. Forward links are
 * read a seed at a time, because that is the only way to know which seed a
 * citing work cites: one request per seed for every 200 citing works taken.
 */
export async function openalexSnowballLinks(
  seedIds: string[],
  options: { direction: Direction; citationsPerSeed: number; citingOrder: CitingOrder },
): Promise<SnowballLinks> {
  let requests = 0;
  const backward = options.direction !== "forward";
  const forward = options.direction !== "backward";

  // The seeds themselves, with their reference lists: PMIDs and PMCIDs are
  // asked for apart, each with its own filter
  const byId = new Map<string, OpenAlexWork>();
  for (const [field, ids, idOf] of [
    ["pmid", seedIds.filter(p => !isPmcid(p)), pmidOf],
    ["pmcid", seedIds.filter(isPmcid), pmcidOf],
  ] as const) {
    for (let i = 0; i < ids.length; i += SEEDS_PER_FILTER) {
      const r = await openalexList(`filter=${field}:${ids.slice(i, i + SEEDS_PER_FILTER).join("|")}&per_page=${OPENALEX_PAGE}&select=id,ids,title,publication_year,cited_by_count,referenced_works`);
      requests++;
      for (const w of r.results ?? []) {
        const id = idOf(w);
        const have = byId.get(id);
        // Two OpenAlex works can carry one id; the more cited is the fuller record
        if (id && (!have || (w.cited_by_count ?? 0) > (have.cited_by_count ?? 0))) byId.set(id, w);
      }
    }
  }
  const works = seedIds.map(p => byId.get(p) ?? null);
  const seedPmids = seedIds.filter(isPmcid).map(p => byId.get(p)).map(w => (w ? pmidOf(w) : "")).filter(Boolean);
  const found = works.filter((w): w is OpenAlexWork => w !== null);

  // Backward: which of the cited works PubMed holds
  const cited = new Map<string, Link>();
  let citedInAll = 0;
  if (backward) {
    const all = new Set(found.flatMap(w => (w.referenced_works ?? []).map(shortId)));
    citedInAll = all.size;
    const withRefs = found.filter(w => (w.referenced_works ?? []).length > 0);
    for (let i = 0; i < withRefs.length; i += SEEDS_PER_FILTER) {
      const ids = withRefs.slice(i, i + SEEDS_PER_FILTER).map(w => shortId(w.id));
      const r = await readAll(`cited_by:${ids.join("|")},has_pmid:true`, "", MAX_PAGES * OPENALEX_PAGE);
      requests += Math.max(1, Math.ceil(r.works.length / OPENALEX_PAGE));
      for (const w of r.works) {
        const pmid = pmidOf(w);
        if (pmid) cited.set(shortId(w.id), { id: pmid, citations: w.cited_by_count ?? 0 });
      }
    }
  }

  // Forward: a seed at a time
  const seeds: SnowballSeed[] = [];
  const read: (SeedLinks | null)[] = [];
  for (let i = 0; i < seedIds.length; i++) {
    const w = works[i];
    if (!w) {
      seeds.push({ n: i + 1, pmid: seedIds[i], found: false, title: "", year: null, references: null, referencesInPubmed: null, citing: null, cut: false });
      read.push(null);
      continue;
    }
    const refs = (w.referenced_works ?? []).map(shortId);
    const back = backward ? refs.map(id => cited.get(id)).filter((l): l is Link => !!l) : null;
    let fwd: Link[] | null = null;
    let citing: number | null = null;
    if (forward) {
      if ((w.cited_by_count ?? 0) === 0) {
        fwd = [];
        citing = 0;
      } else {
        const sort = options.citingOrder === "newest" ? "publication_date:desc" : "cited_by_count:desc";
        const r = await readAll(`cites:${shortId(w.id)},has_pmid:true`, `&sort=${sort}`, options.citationsPerSeed);
        requests += Math.max(1, Math.ceil(r.works.length / OPENALEX_PAGE));
        citing = r.count;
        fwd = r.works.map(c => ({ id: pmidOf(c), citations: c.cited_by_count ?? 0 })).filter(l => l.id);
      }
    }
    seeds.push({
      n: i + 1, pmid: seedIds[i], found: true, title: w.title ?? "", year: w.publication_year ?? null,
      references: refs.length, referencesInPubmed: back ? back.length : null,
      citing, cut: citing != null && citing > options.citationsPerSeed,
    });
    read.push({ backward: back, forward: fwd });
  }

  return { seeds, read, backwardNotInPubmed: backward ? Math.max(0, citedInAll - cited.size) : 0, seedPmids, requests };
}

// ── Citation counts (2026-12-23) ─────────────────────────────────────────────
// OpenAlex's cited_by_count for PubMed and PubMed Central records, added to
// search results by server/citations.ts. The website does the same (its
// openalexCitationCounts page-global). The counts are a courtesy and
// snowballing is not, so they come out of the allowance only while
// CITATION_COUNT_RESERVE_USD is left, and each request is tried once, briefly:
// a search is never held up or failed for them.
export const CITATION_COUNT_RESERVE_USD = 0.02;
export const CITATION_COUNT_TIMEOUT_MS = 8000;

/**
 * Counts for the given PMIDs and PMCIDs (PMC and digits): a Map from each id
 * OpenAlex holds to its count. Throws, with a sentence to pass on, when the
 * counts cannot be had.
 */
export async function openalexCitationCounts(ids: string[]): Promise<Map<string, number>> {
  if (remainingUsd < CITATION_COUNT_RESERVE_USD) {
    throw new Error(`OpenAlex's daily allowance is nearly used up, and what is left is kept for snowballing; counts return after midnight UTC.${KEY_HINT}`);
  }
  const counts = new Map<string, number>();
  const groups: Array<[string, string[], (w: OpenAlexWork) => string]> = [
    ["pmid", ids.filter(id => !isPmcid(id)), pmidOf],
    ["pmcid", ids.filter(isPmcid), pmcidOf],
  ];
  for (const [field, list, idOf] of groups) {
    for (let i = 0; i < list.length; i += SEEDS_PER_FILTER) {
      const batch = list.slice(i, i + SEEDS_PER_FILTER);
      await limit();
      const url = `${OPENALEX_BASE}/works?filter=${field}:${batch.join("|")}&per_page=${OPENALEX_PAGE}&select=ids,cited_by_count&include_pulled=true${OPENALEX_API_KEY ? `&api_key=${encodeURIComponent(OPENALEX_API_KEY)}` : ""}`;
      let r: Reply;
      try {
        r = await fetchUpstream("OpenAlex", url, CITATION_COUNT_TIMEOUT_MS);
      } catch {
        throw new Error("OpenAlex, which supplies them, did not answer in time.");
      }
      noteAllowance(r);
      if (r.status === 429) throw new Error(`OpenAlex's daily allowance is used up; counts return after midnight UTC.${KEY_HINT}`);
      if (!r.ok) throw new Error(`OpenAlex, which supplies them, is having trouble (HTTP ${r.status}).`);
      const j = (await r.json()) as OpenAlexList;
      for (const w of j.results ?? []) {
        const id = idOf(w);
        // Two OpenAlex works can carry one id; the more cited is the fuller record
        if (id && batch.includes(id)) counts.set(id, Math.max(counts.get(id) ?? 0, w.cited_by_count ?? 0));
      }
    }
  }
  return counts;
}
