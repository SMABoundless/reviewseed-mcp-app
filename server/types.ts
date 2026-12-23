// Shared types across all four source adapters. One unified Article shape —
// `pmid` doubles as the generic record key (PMID / PMCID / ERIC accession /
// NCT id) so pool, harvest, and list plumbing work unchanged across sources.

export type Source = "pubmed" | "pmc" | "eric" | "trials";

export interface Article {
  src: Source;
  pmid: string;
  doi: string;
  title: string;
  authors: string[];
  year: string;
  journal: string;
  keywords: string[];
  mesh: string[];
  eric: string[];
  abstract: string;
  pubtypes: string[];
  url: string;
  // PubMed only, and only on a record from the NCBI Bookshelf: a whole book,
  // or a chapter of one. A journal article carries no `kind`. Exports read it
  // to type the record, since nothing else on the record says it is a book.
  kind?: "book" | "chapter";
  // PubMed Central only: the PMID of the same article in PubMed, when it has
  // one. A PMC record's key (`pmid`) is its PMCID, so this is where the PMID
  // goes. About one PMC record in eleven has no PubMed record and carries none.
  pubmedId?: string;
  // PubMed and PubMed Central only, added to search results by
  // server/citations.ts: the record's citation count in OpenAlex. Absent when
  // OpenAlex does not hold the record or the counts could not be had.
  citations?: number;
  peerReviewed?: boolean;
  ctStatus?: string;
  hasResults?: boolean;
}

export interface SearchResult {
  articles: Article[];
  total: number;
  error?: string;
  nextPageToken?: string | null; // trials only
}

export interface VocabRow {
  id?: string;   // MeSH descriptor id, when known
  label: string;
  via?: string | null; // the synonym/entry-term that matched, if not a direct label match
}

export interface VocabDetails {
  scopeNote: string; // MeSH only
  terms: string[];   // entry terms (MeSH) / Use-For synonyms (ERIC)
  bt: string[];       // broader
  nt: string[];       // narrower
}

export interface AdvField {
  label: string;
  tag: string;
}
