// PubMed Central's search syntax: the part of the PMC source that is pure
// string-building, kept apart from the fetching in pmc.ts so the query
// builders can use it without pulling in the network code.
//
// SHARED LOGIC. The website has behavioral twins (index.html's page-globals
// pmcKwTag / pmcKwTerm / pmcAssembleTerm / PMC_FIELDS / PMC_COVERAGE_NOTE /
// pmcSearchUrl). The formatters run tests/fixtures/formatter-parity.json and
// the field list and the note are pinned in the generated shared-surface.json.
//
// Every tag below was run against E-utilities (db=pmc) on 2026-12-18 and its
// `querytranslation` read back. That matters more here than for PubMed: PMC
// does not reject a tag it does not have. It searches All Fields instead and
// says nothing, so a wrong tag broadens a search without a word.
import type { AdvField } from "./types.js";

// PMC has no abstract-only field and reads [ab] as All Fields, as PubMed does,
// so `ab` is emitted as [tiab]. `body` is PMC's full-text field (Body - All
// Words); a search of it also finds what [tiab] finds.
export function pmcKwTag(tag: string): string {
  return tag === "ab" ? "tiab" : tag;
}

// A keyword always carries a field tag. An untagged term is searched in All
// Fields, which in PMC includes every article's reference list: an article
// that merely cites a paper on the topic is then retrieved. `all` is emitted
// as an explicit [all] when the user chooses it, and lintQuery says what it does.
export const pmcKwTerm = (term: string, tag: string): string => `"${term}"[${pmcKwTag(tag || "tiab")}]`;

// A date range must go unquoted: "2020:2024"[dp] finds nothing in PMC, where
// 2020:2024[dp] finds the five years.
const DATE_RANGE = /^\d{4}(\/\d{1,2}){0,2}\s*:\s*\d{4}(\/\d{1,2}){0,2}$/;

export const pmcAssembleTerm = (field: string, value: string): string => {
  const t = value.trim();
  const v = DATE_RANGE.test(t) ? t.replace(/\s+/g, "") : /^".*"$/.test(t) ? t : `"${t}"`;
  return `${v}[${field}]`;
};

// PMC's own field names, in alphabetical order as on its advanced-search page.
export const PMC_FIELDS: AdvField[] = [
  { label: "Acknowledgments", tag: "acknowledgments" },
  { label: "Affiliation", tag: "ad" },
  { label: "All Fields (includes reference lists)", tag: "all" },
  { label: "Article Identifier (DOI)", tag: "pid" },
  { label: "Author", tag: "au" },
  { label: "Author - Corporate", tag: "cn" },
  { label: "Author - First", tag: "1au" },
  { label: "Author - Identifier", tag: "auid" },
  { label: "Author - Last", tag: "lastau" },
  { label: "Body - All Words (full text)", tag: "body" },
  { label: "Conflict of Interest Statements", tag: "cois" },
  { label: "Data Availability", tag: "data availability" },
  { label: "Date - Entry", tag: "edat" },
  { label: "Date - Modification", tag: "lr" },
  { label: "Date - PMC Live", tag: "pmclivedate" },
  { label: "Date - Publication", tag: "dp" },
  { label: "EC/RN Number", tag: "rn" },
  { label: "Figure/Table Caption", tag: "caption" },
  { label: "Filter", tag: "filter" },
  { label: "Grants and Funding", tag: "gr" },
  { label: "Investigator", tag: "ir" },
  { label: "Issue", tag: "ip" },
  { label: "Journal", tag: "ta" },
  { label: "Language", tag: "la" },
  { label: "MeSH Major Topic", tag: "majr" },
  { label: "MeSH Subheading", tag: "sh" },
  { label: "MeSH Terms", tag: "mh" },
  { label: "Methods", tag: "methods" },
  { label: "PMID", tag: "pmid" },
  { label: "Pagination", tag: "pg" },
  { label: "Reference", tag: "reference" },
  { label: "Section Title", tag: "section title" },
  { label: "Supplementary Concept", tag: "nm" },
  { label: "Title", tag: "ti" },
  { label: "Title/Abstract", tag: "tiab" },
  { label: "Volume", tag: "vi" },
];

// PubMed tags PMC does not have. Each one came back from PMC as All Fields.
// The lint rule `pmc-field-tag` names them in a query; nothing else may rely
// on this being a complete list of what PMC lacks.
export const PMC_UNSUPPORTED_TAGS: Record<string, string> = {
  "pt": "publication type", "ptyp": "publication type", "publication type": "publication type",
  "ab": "abstract only", "abstract": "abstract only",
  "ot": "other term (author keywords)", "other term": "other term (author keywords)", "kwd": "author keywords",
  "doi": "DOI",
  "pa": "pharmacological action", "pharmacological action": "pharmacological action",
  "tt": "transliterated title", "transliterated title": "transliterated title",
  "si": "secondary source ID", "secondary source id": "secondary source ID",
  "ps": "personal name as subject", "subject - personal name": "personal name as subject",
  "book": "book", "isbn": "ISBN", "pubn": "publisher", "publisher": "publisher",
  "dcom": "completion date", "date - completion": "completion date",
  "mhda": "MeSH date", "date - mesh": "MeSH date",
};

// [tw] is a real PMC tag, but not the PubMed one: in PubMed it is Text Word
// (title, abstract, headings and more); in PMC it is the whole article body.
export const PMC_FULL_TEXT_ALIASES = new Set(["tw", "text word"]);

// Shown wherever a PMC count or result list is. The share is PMC records that
// also have a PubMed record (11.8 million) over all of PubMed (41.6 million),
// read from E-utilities on 2026-12-18.
export const PMC_COVERAGE_NOTE =
  "PubMed Central holds about 28% of PubMed's records (checked December 2026), mostly from recent years. " +
  "A PubMed Central search adds to a PubMed search; it does not replace one.";

/** The same search on PMC's own site. */
export const pmcSearchUrl = (query: string): string =>
  `https://pmc.ncbi.nlm.nih.gov/search/?term=${encodeURIComponent(query.replace(/\n/g, " ").trim())}`;
