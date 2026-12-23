// Snowballing (citation searching): from a set of seed records, the works
// they cite and the works that cite them, ranked by how many of the seeds
// each is linked to.
//
// SHARED LOGIC. The website has a twin of everything in this file as
// page-globals in its index.html (rankCandidates, linksInWords, bySeeds,
// laterVersion, snowballSummary, snowballMethods, OPENALEX_REFERENCE). Both run tests/fixtures/
// snowball-parity.json. Change the fixture first, then both copies.
//
// Everything here is pure: the links are read elsewhere (server/openalex.ts
// here, the page's own fetch on the website) and handed in. Candidates are
// named by PMID throughout, because a candidate is only of use to ReviewSeed
// if PubMed holds it: that is where its MeSH headings come from. A seed can
// also be a PubMed Central record, named by its PMCID (2026-12-19); the
// candidates it leads to are still PubMed records.
//
// The ranking follows the snowballing in the OpenAlex and Semantic Scholar
// MCP apps, so the three order candidates the same way.

export type LinkKind = "cited_by_seed" | "cites_seed";

/** One citation between a candidate and a seed; `seed` is the seed's number, from 1. */
export interface SnowballLink {
  seed: number;
  kind: LinkKind;
}

/** The record at the other end of a citation from a seed. */
export interface Link {
  /** PMID */
  id: string;
  /** Times cited, as the citation source counts it; breaks ties in the ranking */
  citations: number;
}

/** What was read for one seed. A side is null when it was not asked for or could not be read. */
export interface SeedLinks {
  /** The records the seed cites */
  backward: Link[] | null;
  /** The records that cite the seed */
  forward: Link[] | null;
}

export interface Ranked {
  id: string;
  citations: number;
  /** How many different seeds it is linked to */
  seeds: number;
  links: SnowballLink[];
}

/**
 * The candidates: every record linked to a seed that is not itself a seed,
 * the most connected first. A record linked to more seeds comes before one
 * linked to fewer; then one with more links of either kind; then the more
 * cited; then by PMID, so the order is the same every time.
 *
 * `read[i]` holds the links of seed i, or null when that seed was not read.
 */
export function rankCandidates(seedIds: string[], read: (SeedLinks | null)[]): Ranked[] {
  const isSeed = new Set(seedIds);
  const found = new Map<string, Ranked>();

  read.forEach((links, i) => {
    if (!links) return;
    for (const [kind, side] of [["cited_by_seed", links.backward], ["cites_seed", links.forward]] as const) {
      for (const link of side ?? []) {
        // A seed that cites another seed is not a candidate
        if (isSeed.has(link.id)) continue;
        let candidate = found.get(link.id);
        if (!candidate) {
          candidate = { id: link.id, citations: link.citations, seeds: 0, links: [] };
          found.set(link.id, candidate);
        }
        if (candidate.links.some(l => l.seed === i + 1 && l.kind === kind)) continue;
        candidate.links.push({ seed: i + 1, kind });
      }
    }
  });

  const candidates = [...found.values()];
  for (const c of candidates) {
    c.seeds = new Set(c.links.map(l => l.seed)).size;
    c.links.sort((a, b) => a.seed - b.seed || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
  }
  candidates.sort((a, b) =>
    b.seeds - a.seeds || b.links.length - a.links.length || b.citations - a.citations || Number(a.id) - Number(b.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return candidates;
}

/** How many candidates are linked to each number of seeds, most seeds first. */
export function bySeeds(candidates: Pick<Ranked, "seeds">[]): { seeds: number; records: number }[] {
  const counts = new Map<number, number>();
  for (const c of candidates) counts.set(c.seeds, (counts.get(c.seeds) ?? 0) + 1);
  return [...counts].map(([seeds, records]) => ({ seeds, records })).sort((a, b) => b.seeds - a.seeds);
}

const list = (items: (string | number)[]): string =>
  items.length <= 2 ? items.join(" and ") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

/** "seed 3", "seeds 1 and 4", "seeds 1, 2 and 5" */
export function seedNumbers(numbers: number[]): string {
  return `seed${numbers.length === 1 ? "" : "s"} ${list(numbers)}`;
}

/** How a candidate is linked to the seeds, in words: "cited by seeds 1 and 4; cites seed 2". */
export function linksInWords(links: SnowballLink[]): string {
  const parts: string[] = [];
  for (const [kind, verb] of [["cited_by_seed", "cited by"], ["cites_seed", "cites"]] as const) {
    const these = links.filter(l => l.kind === kind);
    if (these.length > 0) parts.push(`${verb} ${seedNumbers(these.map(l => l.seed))}`);
  }
  return parts.join("; ");
}

/**
 * A record a seed is listed as citing, dated in PubMed more than a year after
 * that seed. A seed cannot cite what had not been written, so this is a later
 * version of the work it cited: OpenAlex keeps the versions of a work as one
 * record and gives it the newest version's PMID, which is the one fetched.
 * Seen with Cochrane reviews (a 2019 seed "citing" a 2025 update). One year is
 * allowed for work cited in press.
 *
 * `year` is the record's year as PubMed gives it; `seedYears[n - 1]` is the
 * year of seed n. Returns the seeds concerned and a note for the reader, or
 * null when the dates are in order or not known.
 */
export function laterVersion(links: SnowballLink[], year: string | number | null, seedYears: (number | null)[]): { seeds: number[]; note: string } | null {
  const found = /\d{4}/.exec(String(year ?? ""));
  if (!found) return null;
  const y = Number(found[0]);
  const seeds = links
    .filter(l => l.kind === "cited_by_seed" && seedYears[l.seed - 1] != null && y > (seedYears[l.seed - 1] as number) + 1)
    .map(l => l.seed);
  if (seeds.length === 0) return null;
  return {
    seeds,
    note: `Dated ${y} in PubMed, after ${seedNumbers(seeds)}, which ${seeds.length === 1 ? "cites" : "cite"} it. This is probably a later version of the work cited: OpenAlex keeps the versions of a work, such as the updates of a Cochrane review, as one record.`,
  };
}

/**
 * The reference OpenAlex asks its users to cite (help.openalex.org/how-to/
 * citing-openalex, read 2026-12-14). Its data is CC0, so this is a courtesy
 * and not a condition; it is shown beside the methods paragraph, where a
 * reviewer is already copying text for a write-up.
 */
export const OPENALEX_REFERENCE = "Priem, J., Piwowar, H., & Orr, R. (2022). OpenAlex: A fully-open index of scholarly works, authors, venues, institutions, and concepts. ArXiv. https://arxiv.org/abs/2205.01833";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
// Not toLocaleString: the two repos run in different engines, and the fixture needs one answer
const num = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/**
 * A candidate's citation count as shown beside its links ("757 citations in
 * OpenAlex"). The count is OpenAlex's `cited_by_count`, read with the links;
 * naming the source matters, since other indexes count differently.
 */
export function citationsInWords(n: number): string {
  return `${num(n)} citation${n === 1 ? "" : "s"} in OpenAlex`;
}
const records = (n: number): string => `${num(n)} record${n === 1 ? "" : "s"}`;

export type Direction = "both" | "backward" | "forward";
export type CitingOrder = "most_cited" | "newest";

export interface SnowballFacts {
  /** The day the snowballing was run, as YYYY-MM-DD */
  date: string;
  direction: Direction;
  /** Seeds given */
  seeds: number;
  /** Seeds the citation source has no record for */
  seedsNotFound: number;
  /**
   * Of the seeds found, those given as PubMed Central records (by PMCID).
   * Absent or 0 when every seed was a PubMed record.
   */
  pmcSeeds?: number;
  /** Candidates the seeds cite, and candidates citing the seeds; a record can be both */
  backward: number;
  forward: number;
  /** Works in the seeds' reference lists that have no PubMed record, so were not taken */
  backwardNotInPubmed: number;
  /** The numbers of the seeds whose reference list the citation source does not hold */
  noReferenceList: number[];
  /** Seeds with more citing records than were read */
  cut: number;
  citationsPerSeed: number;
  citingOrder: CitingOrder;
  /** Candidates after repeats and the seeds are removed */
  candidates: number;
  minSeeds: number;
  /** Candidates linked to at least minSeeds seeds */
  kept: number;
}

/** One line saying what the snowballing found, for the top of a result. */
export function snowballSummary(f: Pick<SnowballFacts, "seeds" | "seedsNotFound" | "candidates" | "minSeeds" | "kept">): string {
  const from = `${num(f.seeds - f.seedsNotFound)} seed${f.seeds - f.seedsNotFound === 1 ? "" : "s"}`;
  const missing = f.seedsNotFound > 0 ? ` (${num(f.seedsNotFound)} more could not be found in OpenAlex)` : "";
  if (f.candidates === 0) return `Snowballing from ${from}${missing} found no other PubMed records.`;
  const kept = f.minSeeds > 1 ? `, ${num(f.kept)} of them linked to ${f.minSeeds} or more seeds` : "";
  return `Snowballing from ${from}${missing} found ${records(f.candidates)} in PubMed${kept}.`;
}

/**
 * A paragraph for a review's methods section, saying what was searched, when,
 * from what and with what limits: the things PRISMA-S asks to be reported for
 * citation searching.
 */
export function snowballMethods(f: SnowballFacts): string {
  const [y, m, d] = f.date.split("-").map(Number);
  const day = `${d} ${MONTHS[m - 1]} ${y}`;
  const read = f.seeds - f.seedsNotFound;
  const missing = f.seedsNotFound > 0
    ? ` OpenAlex had no record for ${num(f.seedsNotFound)} further seed${f.seedsNotFound === 1 ? "" : "s"}.`
    : "";
  const pmc = Math.min(f.pmcSeeds ?? 0, read);
  const from = pmc === 0 ? `${num(read)} PubMed record${read === 1 ? "" : "s"}`
    : pmc === read ? `${num(read)} PubMed Central record${read === 1 ? "" : "s"}`
    : `${records(read)} (${num(read - pmc)} from PubMed and ${num(pmc)} from PubMed Central)`;
  const sentences = [
    `Citation searching was carried out on ${day} using citation data from OpenAlex (https://openalex.org), starting from ${from}.${missing}`,
  ];
  if (f.direction !== "forward") {
    const dropped = f.backwardNotInPubmed > 0 ? `; ${num(f.backwardNotInPubmed)} further cited work${f.backwardNotInPubmed === 1 ? " has" : "s have"} no PubMed record` : "";
    const gap = f.noReferenceList.length > 0 ? `; OpenAlex holds no reference list for ${seedNumbers(f.noReferenceList)}` : "";
    sentences.push(`Backward: the works in each seed's reference list, as OpenAlex records it (${records(f.backward)}${dropped}${gap}).`);
  }
  if (f.direction !== "backward") {
    const cap = f.cut > 0
      ? `; for ${f.cut === 1 ? "1 seed" : `${num(f.cut)} seeds`} with more than ${num(f.citationsPerSeed)} such works, only the ${num(f.citationsPerSeed)} ${f.citingOrder === "newest" ? "newest" : "most cited"} were taken`
      : "";
    sentences.push(`Forward: the works OpenAlex lists as citing each seed (${records(f.forward)}${cap}).`);
  }
  sentences.push("Only works with a PubMed record were taken. Retracted and withdrawn records were not left out.");
  const kept = f.minSeeds > 1 ? `, of which ${num(f.kept)} ${f.kept === 1 ? "is" : "are"} linked to ${f.minSeeds} or more seeds` : "";
  sentences.push(`After repeats and the seeds themselves were removed, ${records(f.candidates)} remained${kept}.`);
  return sentences.join(" ");
}
