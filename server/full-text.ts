// What full text adds: the PubMed Central version of a search run beside the
// PubMed one, and the records only PubMed Central finds.
//
// SHARED LOGIC. The website has a twin of everything in this file as
// page-globals in its index.html (FULL_TEXT_LINK_LIMIT, fullTextFields,
// fullTextSummary, fullTextMethods, fullTextCautions). Both run
// tests/fixtures/full-text-parity.json. Change the fixture first, then both
// copies.
//
// Everything here is pure. The searches and the matching are done elsewhere
// (server/full-text-run.ts here, the page's own fetch on the website) and the
// counts handed in.
import type { KwFields } from "./query.js";

/**
 * The most records NCBI's link service will carry across between PubMed and
 * PubMed Central in one request. Above it the service does not refuse: it
 * returns a short set or nothing at all (seen 2026-12-19: 541,423 PubMed
 * records linked to 188 PMC records where the true overlap was 5,982). So a
 * set is measured before it is linked, and never linked when it is larger.
 */
export const FULL_TEXT_LINK_LIMIT = 10000;

/**
 * Which keywords the PubMed Central side searches in full text.
 *
 * "all": every keyword, whatever field was chosen for it, so the comparison
 * answers "what does full text add to this search". "as-set": the fields as
 * the searcher chose them, so only keywords marked full text (`body`) are.
 * "auto" means "as-set" when at least one keyword is marked full text, and
 * "all" otherwise: a search with no full-text keyword would compare like with
 * like and show only the two databases' coverage.
 *
 * The PubMed side always keeps the searcher's own fields; PubMed reads `body`
 * as title and abstract.
 */
export type FullTextMode = "auto" | "all" | "as-set";

export function fullTextFields(keywords: string[], kwFields: KwFields, mode: FullTextMode = "auto"): {
  mode: "all" | "as-set";
  fields: KwFields;
  fullText: string[];
} {
  const marked = keywords.filter(k => kwFields[k] === "body");
  const resolved = mode === "auto" ? (marked.length ? "as-set" : "all") : mode;
  if (resolved === "as-set") return { mode: "as-set", fields: { ...kwFields }, fullText: marked };
  const fields: KwFields = { ...kwFields };
  for (const k of keywords) fields[k] = "body";
  return { mode: "all", fields, fullText: [...keywords] };
}

export interface FullTextFacts {
  /** The day the comparison was run, as YYYY-MM-DD */
  date: string;
  /** Keywords in the search */
  keywords: number;
  /** The keywords searched in full text on the PubMed Central side */
  fullText: string[];
  /** Records the PubMed Central search finds */
  pmcTotal: number;
  /** Records the PubMed search finds */
  pubmedTotal: number;
  /** PubMed Central records the PubMed search also finds; null when the sets were too large to match */
  overlap: number | null;
  /** PubMed Central records the PubMed search does not find; null when too large to match */
  added: number | null;
  /** Of those, the ones that have a PubMed record */
  addedInPubmed: number | null;
  /** PubMed Central records with no PubMed record: always known, since the PubMed search cannot find them */
  notInPubmed: number;
  /**
   * Added records too new for NCBI to have linked them to their PubMed record,
   * and too many to check one by one: some may be found by the PubMed search
   */
  unlinked: number;
  /** Advanced-search snippets in each search; they are per-database, so they can differ */
  snippets: { pubmed: number; pmc: number };
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
// Not toLocaleString: the two repos run in different engines, and the fixture needs one answer
const num = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const records = (n: number): string => `${num(n)} record${n === 1 ? "" : "s"}`;
const list = (items: string[]): string =>
  items.length <= 2 ? items.join(" and ") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
const snippetsIn = (n: number): string => n === 0 ? "none" : `${num(n)} advanced-search snippet${n === 1 ? "" : "s"}`;

/** "its keyword" / "both keywords" / "all 3 keywords" / `"a" and "b"`: what was searched in full text */
function fullTextWords(f: Pick<FullTextFacts, "keywords" | "fullText">): string {
  const n = f.fullText.length;
  if (n === f.keywords) return n === 1 ? "its keyword" : n === 2 ? "both keywords" : `all ${num(n)} keywords`;
  return list(f.fullText.map(k => `"${k}"`));
}

/**
 * How the added records divide, as the end of a sentence about them. `inPubmed`
 * and `notIn` phrase the two kinds for one record and for several.
 */
function addedSplit(
  f: FullTextFacts,
  inPubmed: [string, string],
  notIn: [string, string],
  all: { inPubmed: string; notIn: string },
): string {
  const added = f.added ?? 0, inP = f.addedInPubmed ?? 0, out = f.notInPubmed;
  if (added === 1) return inP ? inPubmed[0] : notIn[0];
  if (inP === added) return all.inPubmed;
  if (out === added) return all.notIn;
  return `${num(inP)} ${inPubmed[inP === 1 ? 0 : 1]}, and ${num(out)} ${notIn[out === 1 ? 0 : 1]}`;
}

/** One line saying what full text added, for the top of a result. */
export function fullTextSummary(f: FullTextFacts): string {
  // With no keyword in full text, the difference is PubMed Central's, not full text's
  const adds = f.fullText.length ? "Full text adds" : "PubMed Central adds";
  if (f.pmcTotal === 0) return "PubMed Central finds no records for this search, so there is nothing to add.";
  if (f.added === null) {
    const one = f.notInPubmed === 1;
    return `PubMed Central finds ${records(f.pmcTotal)} and PubMed ${records(f.pubmedTotal)}: too many to match record by record, ` +
      `since NCBI links at most ${num(FULL_TEXT_LINK_LIMIT)} at a time. Only the ${records(f.notInPubmed)} that ${one ? "is" : "are"} not in PubMed at all ` +
      `${one ? "is" : "are"} known to be added. Narrow the search to see the rest.`;
  }
  if (f.added === 0) {
    return `${adds} nothing here: the PubMed search also finds ${f.pmcTotal === 1 ? "the record" : `all ${records(f.pmcTotal)}`} PubMed Central finds.`;
  }
  const split = f.added === 1 ? "It " : (f.addedInPubmed && f.notInPubmed) ? `Of the ${num(f.added)}, ` : "";
  const rest = addedSplit(f,
    ["is in PubMed, but the PubMed search misses it", "are in PubMed but the PubMed search misses them"],
    ["is not in PubMed at all", "are not in PubMed at all"],
    { inPubmed: "All of them are in PubMed, but the PubMed search misses them", notIn: "None of them is in PubMed" });
  return `${adds} ${records(f.added)}: PubMed Central finds ${num(f.pmcTotal)} for this search, and the PubMed search finds ${f.overlap ? num(f.overlap) : "none"} of them. ` +
    `${split}${rest}.`;
}

/**
 * A paragraph for a review's methods section: what was searched where, when,
 * how the two databases' records were matched, and what came of it.
 */
export function fullTextMethods(f: FullTextFacts): string {
  const [y, m, d] = f.date.split("-").map(Number);
  const day = `${d} ${MONTHS[m - 1]} ${y}`;
  const n = f.fullText.length;
  const how = n === 0
    ? "with every keyword searched in title and abstract, and compared with the same search in PubMed"
    : `with ${fullTextWords(f)} searched in the full text of articles${n < f.keywords ? " and the other keywords in title and abstract" : ""}, ` +
      "and compared with the same search in PubMed, where keywords are searched in title and abstract";
  const adder = n ? "full-text searching" : "searching PubMed Central";
  const sentences = [
    `On ${day}, the search was run in PubMed Central through NCBI's E-utilities ${how}.`,
    `PubMed Central returned ${records(f.pmcTotal)} and PubMed ${records(f.pubmedTotal)}.`,
  ];
  if (f.pmcTotal > 0 && f.added === null) {
    const one = f.notInPubmed === 1;
    sentences.push(`The two sets were too large to match record by record (NCBI links at most ${num(FULL_TEXT_LINK_LIMIT)} records at a time), so what ${adder} added was not determined; ${records(f.notInPubmed)} from PubMed Central ${one ? "is" : "are"} not in PubMed.`);
  } else if (f.pmcTotal > 0) {
    const overlap = f.overlap ?? 0;
    const shared = overlap === f.pmcTotal
      ? (f.pmcTotal === 1 ? "the PubMed Central record was" : `all ${num(f.pmcTotal)} PubMed Central records were`)
      : overlap === 0 ? "none of the PubMed Central records was"
      : `${num(overlap)} of the PubMed Central records ${overlap === 1 ? "was" : "were"}`;
    sentences.push(`Records were matched through NCBI's links between PubMed and PubMed Central records: ${shared} also retrieved by the PubMed search.`);
    if (f.added) {
      const rest = addedSplit(f,
        ["has a PubMed record that the PubMed search did not retrieve", "have a PubMed record that the PubMed search did not retrieve"],
        ["is not in PubMed", "are not in PubMed"],
        { inPubmed: "all of them have a PubMed record that the PubMed search did not retrieve", notIn: "none of them is in PubMed" });
      sentences.push(f.added === 1
        ? `The remaining record is what ${adder} added; it ${rest}.`
        : `${f.overlap ? "The other" : "All"} ${records(f.added)} are what ${adder} added: ${rest}.`);
    }
  }
  sentences.push("No date or other limits were applied to either search.");
  return sentences.join(" ");
}

/** What a reader must weigh before using the result, most important first. */
export function fullTextCautions(f: FullTextFacts): string[] {
  const out: string[] = [];
  if (f.fullText.length === 0) {
    out.push("No keyword is searched in full text, so any difference comes from the two databases' coverage and indexing, not from full text.");
  } else if (f.added) {
    out.push("A full-text match can be a passing mention in the methods, the discussion or a table. Expect a smaller share of relevant records than from a title and abstract search.");
  }
  if (f.unlinked > 0) {
    const one = f.unlinked === 1;
    out.push(`${records(f.unlinked)} counted as added ${one ? "is" : "are"} so new to PubMed Central that NCBI has not yet linked ${one ? "it to its PubMed record" : "them to their PubMed records"}, ` +
      `and there were too many to check one by one; the PubMed search may find ${one ? "it" : "some of them"} too.`);
  }
  if (f.snippets.pubmed !== f.snippets.pmc) {
    out.push(`The PubMed search has ${snippetsIn(f.snippets.pubmed)} and the PubMed Central search has ${snippetsIn(f.snippets.pmc)}, ` +
      "so the two differ by more than where keywords are searched, and the comparison shows that difference too.");
  }
  return out;
}
