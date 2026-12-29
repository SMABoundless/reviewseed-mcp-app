// Screening handoff: RIS / BibTeX / CSV (docs/REPORTS-ROADMAP.md §3.12).
//
// SHARED LOGIC. The website has a behavioral twin (index.html's page-globals
// toRis / toBibtex / toCsv / dedupeRecords / prismaCounts) and both run
// tests/fixtures/export-parity.json.
//
// PURE: records in, text out.
//
// These files are eaten by other people's software — Covidence, Rayyan, Zotero,
// EndNote — so the format details are the feature. Three of them bit hard enough
// to be worth naming here:
//
//   1. RIS tags are `XX  - value` with TWO spaces before the dash, and records
//      end with a bare `ER  -`. Importers are unforgiving about both.
//   2. RIS wants CRLF. Covidence and EndNote historically choke on bare LF.
//   3. BibTeX must brace-protect a title (`{{...}}`) or BibTeX lowercases it,
//      and backslash-escape the characters TeX treats as syntax.
//   4. Both want authors as "Last, First"; see author-names.ts.
//
// The website's PubMed records omit `src` and `url` (its render layer fills them
// in) — a documented divergence — so nothing here may assume those exist.
import { bibtexName, citeName, isEtAl, risName } from "./author-names.js";
import { libkeyUrl } from "./libkey.js";
import type { Article, Source } from "./types.js";

/** Records as they arrive from any of the four adapters, with optional extras. */
export type ExportRecord = Partial<Article> & { pmid: string };

const CRLF = "\r\n";

/**
 * RIS reference type. ERIC accessions carry it in the prefix: EJ is a journal
 * article, ED is a document (report, conference paper, dissertation). Getting
 * this wrong sends a report into a screening tool labelled as a journal article.
 *
 * A PubMed record from the NCBI Bookshelf says what it is in `kind` (set by the
 * PubMed reader): a whole book or a chapter of one. Without `kind` a PubMed
 * record is a journal article, which is also what a record built by hand gets.
 */
export function risType(rec: ExportRecord, source?: Source): string {
  const src = rec.src ?? source;
  if (src === "trials") return "RPRT";                     // a registration, not a paper
  if (/^ED/i.test(rec.pmid)) return "RPRT";                // ERIC document
  if (rec.kind === "book") return "BOOK";
  if (rec.kind === "chapter") return "CHAP";
  return "JOUR";
}

const risLine = (tag: string, value: string) => `${tag}  - ${value}`;

/** One RIS record. Empty fields are omitted rather than emitted blank. */
function risRecord(rec: ExportRecord, source?: Source): string {
  const type = risType(rec, source);
  const lines: string[] = [risLine("TY", type)];
  if (rec.title) lines.push(risLine("TI", rec.title));
  for (const a of rec.authors ?? []) if (!isEtAl(a)) lines.push(risLine("AU", risName(a, rec.src ?? source)));
  // `journal` holds whatever stands where a journal would: for a whole book
  // that is its publisher (PB). For a chapter it is the book, and T2 is where
  // RIS puts a chapter's book title, as it is where it puts an article's journal.
  if (rec.journal) lines.push(risLine(type === "BOOK" ? "PB" : "T2", rec.journal));
  if (rec.year) lines.push(risLine("PY", rec.year));
  if (rec.abstract) lines.push(risLine("AB", rec.abstract.replace(/[\r\n]+/g, " ").trim()));
  if (rec.doi) lines.push(risLine("DO", rec.doi));
  if (rec.pmid) lines.push(risLine("AN", rec.pmid));
  // A PubMed Central record's accession (AN) is its PMCID, and the database
  // is named as PubMed Central, so the pair reads correctly in a reference manager.
  const db = (rec.src ?? source) === "eric" ? "ERIC"
    : (rec.src ?? source) === "trials" ? "ClinicalTrials.gov"
    : (rec.src ?? source) === "pmc" ? "PubMed Central"
    : "PubMed";
  lines.push(risLine("DB", db));
  for (const k of rec.keywords ?? []) lines.push(risLine("KW", k));
  for (const m of rec.mesh ?? []) lines.push(risLine("KW", m));
  for (const e of rec.eric ?? []) lines.push(risLine("KW", e));
  if (rec.url) lines.push(risLine("UR", rec.url));
  lines.push("ER  - ");
  return lines.join(CRLF);
}

export function toRis(records: ExportRecord[], source?: Source): string {
  if (!records.length) return "";
  return records.map(r => risRecord(r, source)).join(CRLF + CRLF) + CRLF;
}

// ── BibTeX ───────────────────────────────────────────────────────────────────
/**
 * Escape what TeX treats as syntax.
 *
 * Order is the whole difficulty. A backslash must become `\textbackslash{}`, but
 * that replacement itself contains braces — so doing it first means the brace
 * rule below re-escapes them into `\textbackslash\{\}`. Backslashes are therefore
 * parked on a sentinel that contains no TeX-special characters, and restored
 * last. A fixture covers it; the first version of this function got it wrong.
 *
 * A brace with no partner is the other trap. BibTeX counts braces even after a
 * backslash, so `\{` on its own leaves the field open and `\}` closes it early,
 * and the rest of the file is misread. Such a brace is parked on a sentinel as
 * well and written as `\textbraceleft{}` or `\textbraceright{}`; paired braces
 * stay `\{` and `\}`.
 */
const TEX_BACKSLASH_SENTINEL = "\u0000TEXBS\u0000";
const TEX_LONE_OPEN_SENTINEL = "\u0000TEXLB\u0000";
const TEX_LONE_CLOSE_SENTINEL = "\u0000TEXRB\u0000";

/** The positions of the braces in `chars` that have no partner. */
function loneBraces(chars: string[]): Set<number> {
  const lone = new Set<number>();
  const open: number[] = [];
  chars.forEach((c, i) => {
    if (c === "{") open.push(i);
    else if (c === "}" && open.pop() === undefined) lone.add(i);
  });
  for (const i of open) lone.add(i);
  return lone;
}

export function texEscape(s: string): string {
  const chars = [...String(s ?? "")];
  const lone = loneBraces(chars);
  return chars
    .map((c, i) => (lone.has(i) ? (c === "{" ? TEX_LONE_OPEN_SENTINEL : TEX_LONE_CLOSE_SENTINEL) : c))
    .join("")
    .replace(/\\/g, TEX_BACKSLASH_SENTINEL)
    .replace(/([&%$#_{}])/g, "\\$1")
    .replace(/~/g, "\\textasciitilde{}")
    .replace(/\^/g, "\\textasciicircum{}")
    .split(TEX_BACKSLASH_SENTINEL).join("\\textbackslash{}")
    .split(TEX_LONE_OPEN_SENTINEL).join("\\textbraceleft{}")
    .split(TEX_LONE_CLOSE_SENTINEL).join("\\textbraceright{}");
}

/**
 * A DOI or an address for a BibTeX field.
 *
 * Zotero, biblatex and the LaTeX packages that make links read these two
 * fields as they stand, so nothing in them is escaped: `\_` would reach the
 * reader as a backslash in the link. (Tested 2026-12-28: Zotero kept the
 * backslashes in 7% of real addresses.) BibTeX still counts their braces,
 * though, and one with no partner would leave the field open or close it
 * early. Such a brace is written as `%7B` or `%7D`, the way a web address
 * writes a brace, so a link made from the field still leads to the same place.
 */
export function bibtexVerbatim(s: string): string {
  const chars = [...String(s ?? "")];
  const lone = loneBraces(chars);
  return chars.map((c, i) => (lone.has(i) ? (c === "{" ? "%7B" : "%7D") : c)).join("");
}

/**
 * Citation key: first author's surname + year + accession. The accession is
 * included because surname+year collides constantly in a review-sized set, and a
 * duplicate key makes BibTeX drop a reference silently.
 *
 * A record built by hand may give its year as a number, so the year is read
 * as text whatever it is.
 */
export function bibtexKey(rec: ExportRecord, source?: Source): string {
  const surname = citeName(rec.authors?.[0] ?? "", rec.src ?? source).family.split(/[\s,]+/)[0].replace(/[^A-Za-z]/g, "") || "anon";
  const year = String(rec.year ?? "").replace(/[^0-9]/g, "") || "nd";
  const id = String(rec.pmid ?? "").replace(/[^A-Za-z0-9]/g, "");
  return `${surname.toLowerCase()}${year}${id ? "-" + id : ""}`;
}

/** a, b, … z, aa, ab, … */
function keySuffix(n: number): string {
  let s = "";
  let i = n;
  do {
    s = String.fromCharCode(97 + (i % 26)) + s;
    i = Math.floor(i / 26) - 1;
  } while (i >= 0);
  return s;
}

/**
 * A key for each record, no two the same whatever their case: BibTeX does not
 * tell "lee2020-PMC1" from "lee2020-pmc1", and drops the second of a pair. A
 * record whose key is taken gets a, b, c… after it.
 *
 * The accession keeps the keys of searched records apart. This is for the
 * records it cannot: ones built by hand with no accession, the same record
 * twice when deduplication is turned off, accessions that differ only in case.
 */
export function bibtexKeys(records: ExportRecord[], source?: Source): string[] {
  const used = new Set<string>();
  return records.map(rec => {
    const base = bibtexKey(rec, source);
    let key = base;
    for (let n = 0; used.has(key.toLowerCase()); n++) key = `${base}${keySuffix(n)}`;
    used.add(key.toLowerCase());
    return key;
  });
}

function bibtexEntry(rec: ExportRecord, source: Source | undefined, key: string): string {
  const ris = risType(rec, source);
  const type = ris === "RPRT" ? "techreport" : ris === "BOOK" ? "book" : ris === "CHAP" ? "incollection" : "article";
  // What `journal` holds differs by type, and so does the BibTeX field for it
  const venue = type === "techreport" ? "institution" : type === "book" ? "publisher" : type === "incollection" ? "booktitle" : "journal";
  const fields: Array<[string, string]> = [];
  // Double braces keep the title's capitalisation; BibTeX lowercases otherwise.
  if (rec.title) fields.push(["title", `{${texEscape(rec.title)}}`]);
  if (rec.authors?.length) fields.push(["author", rec.authors.map(a => bibtexName(a, rec.src ?? source, texEscape)).join(" and ")]);
  if (rec.journal) fields.push([venue, texEscape(rec.journal)]);
  if (rec.year) fields.push(["year", texEscape(rec.year)]);
  // A DOI and an address are written as they stand: see bibtexVerbatim
  if (rec.doi) fields.push(["doi", bibtexVerbatim(rec.doi)]);
  if (rec.pmid) fields.push(["note", texEscape(`Accession ${rec.pmid}`)]);
  if (rec.url) fields.push(["url", bibtexVerbatim(rec.url)]);
  const body = fields.map(([k, v]) => `  ${k} = {${v}}`).join(",\n");
  return `@${type}{${key},\n${body}\n}`;
}

export function toBibtex(records: ExportRecord[], source?: Source): string {
  if (!records.length) return "";
  const keys = bibtexKeys(records, source);
  return records.map((r, i) => bibtexEntry(r, source, keys[i])).join("\n\n") + "\n";
}

// ── CSV ──────────────────────────────────────────────────────────────────────
// `libkey` is the last column: a working full-text route that survives into a
// spreadsheet. Universal form, so each reader resolves to their OWN institution.
// Deliberately absent from RIS and BibTeX — reference managers and screening
// tools use their own link resolver, and a second UR line would compete with the
// canonical URL.
export const CSV_COLUMNS = ["id", "type", "title", "authors", "journal", "year", "doi", "keywords", "url", "libkey"] as const;

/** RFC 4180: quote when the value holds a comma, quote or newline; double quotes. */
export function csvCell(value: string): string {
  const v = String(value ?? "");
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function toCsv(records: ExportRecord[], source?: Source): string {
  const rows = [CSV_COLUMNS.join(",")];
  for (const r of records) {
    rows.push([
      r.pmid ?? "",
      risType(r, source),
      r.title ?? "",
      (r.authors ?? []).join("; "),
      r.journal ?? "",
      r.year ?? "",
      r.doi ?? "",
      [...(r.keywords ?? []), ...(r.mesh ?? []), ...(r.eric ?? [])].join("; "),
      r.url ?? "",
      libkeyUrl(r, source) ?? "",
    ].map(csvCell).join(","));
  }
  // Trailing newline: some parsers drop the last row without it.
  return rows.join(CRLF) + CRLF;
}

// ── Deduplication ────────────────────────────────────────────────────────────
export interface DedupeResult {
  records: ExportRecord[];
  removed: number;
  /** Ids dropped as duplicates, so the count can be audited rather than trusted. */
  removedIds: string[];
  note: string;
}

/**
 * Dedupe WITHIN one export set: by DOI first (the only cross-database identity we
 * can trust), then by accession.
 *
 * This is not cross-database deduplication. A PubMed record and its
 * ClinicalTrials.gov registration for the same study share no identifier, and
 * ReviewSeed exports one database at a time — so that merge happens in the
 * screening tool, and the note says so instead of implying it's done.
 */
export function dedupeRecords(records: ExportRecord[]): DedupeResult {
  const seenDoi = new Set<string>();
  const seenId = new Set<string>();
  const out: ExportRecord[] = [];
  const removedIds: string[] = [];
  for (const r of records) {
    const doi = (r.doi ?? "").trim().toLowerCase().replace(/^https?:\/\/(dx\.)?doi\.org\//, "");
    const id = String(r.pmid ?? "").trim();
    if (doi && seenDoi.has(doi)) { removedIds.push(id); continue; }
    if (id && seenId.has(id)) { removedIds.push(id); continue; }
    if (doi) seenDoi.add(doi);
    if (id) seenId.add(id);
    out.push(r);
  }
  return {
    records: out,
    removed: removedIds.length,
    removedIds,
    note: "Deduplicated within this export only, by DOI then accession. Records duplicated ACROSS databases " +
          "(a paper and its trial registration, say) share no identifier and are not detected here — do that merge " +
          "in your screening tool.",
  };
}

// ── PRISMA flow starting numbers ─────────────────────────────────────────────
export interface PrismaCounts {
  identified: Array<{ source: string; query: string; at: string; total: number }>;
  identifiedTotal: number | null;
  exported: number;
  duplicatesRemoved: number;
  notRecorded: string[];
}

/**
 * The numbers a PRISMA flow diagram starts with, and — as important — the ones
 * ReviewSeed cannot know. Screening and eligibility decisions happen in another
 * tool, so claiming a complete flow diagram here would be a fabrication.
 */
export function prismaCounts(
  searchLog: Array<{ at: string; source: string; query: string; total: number }>,
  exported: number,
  duplicatesRemoved: number,
): PrismaCounts {
  // One entry per database: the most recent search for each, since earlier ones
  // were superseded rather than additional.
  const latest = new Map<string, { source: string; query: string; at: string; total: number }>();
  for (const e of searchLog) latest.set(e.source, { source: e.source, query: e.query, at: e.at, total: e.total });
  const identified = [...latest.values()];
  return {
    identified,
    identifiedTotal: identified.length ? identified.reduce((n, e) => n + e.total, 0) : null,
    exported,
    duplicatesRemoved,
    notRecorded: [
      "Records screened, excluded, and the reasons — those decisions happen in your screening tool.",
      "Reports sought for retrieval, and those not retrieved.",
      "Studies included in the review, and in any synthesis.",
      "Records found by hand-searching, citation-chasing, or from other registers.",
    ],
  };
}
