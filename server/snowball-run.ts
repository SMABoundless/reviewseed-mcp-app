// Runs one snowballing: reads the seeds' citation links from OpenAlex, ranks
// the candidates, and fetches the best of them from PubMed so they come back
// as ordinary ReviewSeed records with their MeSH headings.
import { isPmcid, openalexSnowballLinks, type SnowballSeed } from "./openalex.js";
import { pubmedFetchByIds } from "./pubmed.js";
import {
  bySeeds, laterVersion, linksInWords, OPENALEX_REFERENCE, rankCandidates, snowballMethods, snowballSummary,
  type CitingOrder, type Direction, type SnowballFacts,
} from "./snowball.js";
import type { Article } from "./types.js";

export const SNOWBALL_MAX_SEEDS = 50;
export const SNOWBALL_MAX_SHOWN = 100;
export const SNOWBALL_MAX_CITATIONS = 1000;
// The same default as the OpenAlex MCP app. Fewer, taken most cited first,
// leaves out the newest citing records, which are the ones forward
// snowballing is run to find.
export const SNOWBALL_DEFAULT_CITATIONS = 1000;

export interface SnowballOptions {
  direction: Direction;
  citationsPerSeed: number;
  citingOrder: CitingOrder;
  minSeeds: number;
  limit: number;
}

export interface SnowballReport {
  direction: Direction;
  citationsPerSeed: number;
  citingOrder: CitingOrder;
  minSeeds: number;
  seeds: SnowballSeed[];
  /** Seeds given (PMIDs, or PMCIDs for PubMed Central records) that OpenAlex has no record for */
  seedsNotFound: string[];
  /** Candidates after repeats and the seeds are removed */
  candidates: number;
  /** Candidates linked to at least minSeeds seeds */
  kept: number;
  /** Records returned: the best-ranked of those kept */
  shown: number;
  bySeeds: { seeds: number; records: number }[];
  /**
   * For each record returned, by PMID: how it is linked to the seeds. `note`
   * is set when PubMed dates the record after a seed listed as citing it (a
   * later version of the work cited); `laterThanSeeds` names those seeds.
   */
  links: Record<string, { seeds: number; citations: number; text: string; laterThanSeeds?: number[]; note?: string }>;
  /** Works in the seeds' reference lists that have no PubMed record, so were never candidates (counted once each) */
  citedNotInPubmed: number;
  /** Of the best-ranked candidates asked for, those PubMed returned no record for */
  notReturnedByPubmed: number;
  /** Things the reader should be told: a seed whose citing list was cut, records that are later versions */
  notes: string[];
  summary: string;
  /** A paragraph for a review's methods section */
  methods: string;
  /** The reference OpenAlex asks to be cited when its data is used */
  reference: string;
}

const num = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

export type SnowballResult =
  | { error: string; articles: Article[] }
  | { articles: Article[]; total: number; snowball: SnowballReport };

/**
 * The seeds in what was given, each once, in the order given: PMIDs as
 * digits, and PubMed Central records as PMCIDs (PMC and digits).
 */
export function cleanSeedIds(given: string[]): string[] {
  const out: string[] = [];
  for (const raw of given) {
    const text = String(raw).trim();
    const pmc = /^pmc\s*:?\s*(\d{1,9})$/i.exec(text) ?? /^pmcid[:\s]*pmc\s*(\d{1,9})$/i.exec(text);
    const id = pmc ? `PMC${pmc[1]}` : text.replace(/^pmid[:\s]*/i, "");
    if ((/^\d{1,9}$/.test(id) || isPmcid(id)) && !out.includes(id)) out.push(id);
  }
  return out;
}

export async function runSnowball(given: string[], o: SnowballOptions, today: string = new Date().toISOString().slice(0, 10)): Promise<SnowballResult> {
  const ids = cleanSeedIds(given);
  if (ids.length === 0) return { error: "Give at least one PMID or PMCID to snowball from.", articles: [] };
  if (ids.length > SNOWBALL_MAX_SEEDS) return { error: `Snowballing takes up to ${SNOWBALL_MAX_SEEDS} seeds at a time; ${ids.length} were given.`, articles: [] };

  const links = await openalexSnowballLinks(ids, o);
  const seedsNotFound = links.seeds.filter(s => !s.found).map(s => s.pmid);
  if (seedsNotFound.length === ids.length) {
    return { error: `OpenAlex has no record for ${ids.length === 1 ? "this seed" : "any of these seeds"}, so there are no citation links to follow.`, articles: [] };
  }

  // A seed given by PMCID is left out under its PMID too
  const ranked = rankCandidates([...ids, ...links.seedPmids], links.read);
  const kept = ranked.filter(c => c.seeds >= o.minSeeds);
  const top = kept.slice(0, o.limit);
  const articles = top.length ? await pubmedFetchByIds(top.map(c => c.id)) : [];
  const have = new Set(articles.map(a => a.pmid));

  const facts: SnowballFacts = {
    date: today, direction: o.direction,
    seeds: ids.length, seedsNotFound: seedsNotFound.length,
    pmcSeeds: links.seeds.filter(s => s.found && isPmcid(s.pmid)).length,
    backward: ranked.filter(c => c.links.some(l => l.kind === "cited_by_seed")).length,
    forward: ranked.filter(c => c.links.some(l => l.kind === "cites_seed")).length,
    backwardNotInPubmed: links.backwardNotInPubmed,
    noReferenceList: o.direction === "forward" ? [] : links.seeds.filter(s => s.found && s.references === 0).map(s => s.n),
    cut: links.seeds.filter(s => s.cut).length,
    citationsPerSeed: o.citationsPerSeed, citingOrder: o.citingOrder,
    candidates: ranked.length, minSeeds: o.minSeeds, kept: kept.length,
  };

  const linkMap: SnowballReport["links"] = {};
  const seedYears = links.seeds.map(s => s.year);
  const yearOf = new Map(articles.map(a => [a.pmid, a.year]));
  let later = 0;
  for (const c of top) {
    if (!have.has(c.id)) continue;
    linkMap[c.id] = { seeds: c.seeds, citations: c.citations, text: linksInWords(c.links) };
    const l = laterVersion(c.links, yearOf.get(c.id) ?? null, seedYears);
    if (l) { linkMap[c.id].laterThanSeeds = l.seeds; linkMap[c.id].note = l.note; later++; }
  }

  const notes: string[] = [];
  const order = o.citingOrder === "newest" ? "newest" : "most cited";
  for (const s of links.seeds.filter(s => s.cut)) {
    notes.push(`Seed ${s.n} has ${num(s.citing ?? 0)} citing records in PubMed; only the ${num(o.citationsPerSeed)} ${order} were read${
      o.citationsPerSeed < SNOWBALL_MAX_CITATIONS ? `. Pass a higher citationsPerSeed (up to ${num(SNOWBALL_MAX_CITATIONS)}) to read more.` : ", the most this tool reads for one seed."}`);
  }
  if (later > 0) {
    notes.push(`${later === 1 ? "1 record returned is" : `${later} records returned are`} dated in PubMed after a seed listed as citing ${later === 1 ? "it" : "them"}: probably later versions of the works cited. See \`note\` in snowball.links.`);
  }

  return {
    articles,
    total: kept.length,
    snowball: {
      direction: o.direction, citationsPerSeed: o.citationsPerSeed, citingOrder: o.citingOrder, minSeeds: o.minSeeds,
      seeds: links.seeds, seedsNotFound,
      candidates: ranked.length, kept: kept.length, shown: articles.length,
      bySeeds: bySeeds(kept),
      links: linkMap,
      citedNotInPubmed: links.backwardNotInPubmed,
      notReturnedByPubmed: top.length - articles.length,
      notes,
      summary: snowballSummary(facts),
      methods: snowballMethods(facts),
      reference: OPENALEX_REFERENCE,
    },
  };
}
