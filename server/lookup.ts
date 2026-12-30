// Which parts of a pasted reference list produced no record.
//
// A lookup that returns 38 records for a 40-item list is only useful if it
// says which two are missing. Three different things can go wrong, and they call
// for different fixes, so they are reported separately:
//
//   not-found     an identifier was recognised (a PMID, DOI, EJ/ED or NCT
//                 number) but the source has no record for it — a typo, or a
//                 record that lives in another database.
//   unrecognised  an entry had no identifier this source accepts, and no title
//                 match was made for it.
//   unchecked     the request that would have looked it up failed. That says
//                 nothing about whether the record exists, so it is never
//                 reported as either of the other two.
//
// Pure: no network, no clock. Each source adapter does its own fetching and
// hands the outcome here.
//
// SHARED LOGIC. The website has a behavioral twin (index.html's page-globals
// splitEntries / buildUnmatched / unmatchedSummary) and both run
// tests/fixtures/lookup-parity.json. Change the fixture first, then both.
// How each source finds identifiers and titles is NOT shared: the two repos'
// lookups differ in orchestration by design.

import type { Article } from "./types.js";

export type LookupResult = { articles: Article[]; error?: string } & Partial<UnmatchedReport> & { unmatchedSummary?: string };

export interface UnmatchedEntry {
  /** The identifier, or the pasted entry, trimmed, when it carries none. */
  text: string;
  reason: "not-found" | "unrecognised" | "unchecked";
  /** One sentence a person can act on. */
  message: string;
}

export interface UnmatchedReport {
  unmatched: UnmatchedEntry[];
  /** Entries beyond the cap, so a long list is never silently cut. */
  unmatchedMore?: number;
  /** How many of them all could not be checked. Absent when there are none. */
  unchecked?: number;
}

export const UNMATCHED_CAP = 50;
const ENTRY_TEXT_MAX = 160;

/**
 * One entry per reference. A list with blank lines between references is
 * split on those, so a reference wrapped over several lines stays whole;
 * otherwise each line is an entry.
 */
export function splitEntries(text: string): string[] {
  const t = text.replace(/\r\n?/g, "\n");
  const blocks = t.split(/\n[ \t]*\n+/).map(s => s.trim()).filter(Boolean);
  if (blocks.length > 1) return blocks;
  return t.split("\n").map(s => s.trim()).filter(Boolean);
}

/** Trailing punctuation a DOI picks up when it ends a sentence or sits in brackets. */
export function cleanDoi(raw: string): string {
  return raw.replace(/[.,;:)\]>"']+$/, "");
}

export interface UnmatchedInput {
  text: string;
  /** e.g. "PubMed" — used in the messages. */
  sourceLabel: string;
  /** What this source can resolve, e.g. "PMID or DOI". */
  accepts: string;
  /** Any of these matching an entry means it carries an identifier. */
  idPatterns: RegExp[];
  /** Identifiers recognised in the text, in the order they should be reported. */
  requested: string[];
  /** The subset of `requested` that produced a record. */
  resolved: Set<string>;
  /** Lines for which a title search was tried. */
  titleTried?: Set<string>;
  /** Lines whose title search produced a record. */
  titleMatched?: Set<string>;
  /** Identifiers from `requested`, and lines from `titleTried`, whose request failed. */
  unchecked?: Set<string>;
}

export function buildUnmatched(i: UnmatchedInput): UnmatchedReport {
  const all: UnmatchedEntry[] = [];
  const seen = new Set<string>();
  const unchecked = i.unchecked ?? new Set<string>();

  for (const id of i.requested) {
    if (i.resolved.has(id) || seen.has(id)) continue;
    seen.add(id);
    all.push(unchecked.has(id)
      ? { text: id, reason: "unchecked", message: `Not checked: the ${i.sourceLabel} request for ${id} failed. Look it up again.` }
      : { text: id, reason: "not-found", message: `${i.sourceLabel} has no record for ${id}.` });
  }

  const tried = i.titleTried ?? new Set<string>();
  const matched = i.titleMatched ?? new Set<string>();
  for (const entry of splitEntries(i.text)) {
    // RegExp.test advances lastIndex on a global pattern, so match on a copy.
    if (i.idPatterns.some(p => new RegExp(p.source, p.flags.replace("g", "")).test(entry))) continue;
    const lines = entry.split("\n").map(l => l.trim());
    if (lines.some(l => matched.has(l))) continue;
    const titleTried = lines.some(l => tried.has(l));
    const text = entry.replace(/\s+/g, " ").slice(0, ENTRY_TEXT_MAX);
    if (seen.has(text)) continue;
    seen.add(text);
    if (lines.some(l => unchecked.has(l))) {
      all.push({ text, reason: "unchecked", message: `Not checked: the ${i.sourceLabel} title search for it failed. Look it up again.` });
      continue;
    }
    all.push({
      text,
      reason: "unrecognised",
      message: titleTried
        ? `No ${i.accepts} recognised, and no ${i.sourceLabel} record matched it as a title.`
        : `No ${i.accepts} recognised.`,
    });
  }

  const failed = all.filter(u => u.reason === "unchecked").length;
  const count = failed ? { unchecked: failed } : {};
  if (all.length <= UNMATCHED_CAP) return { unmatched: all, ...count };
  return { unmatched: all.slice(0, UNMATCHED_CAP), unmatchedMore: all.length - UNMATCHED_CAP, ...count };
}

/** "2 of the pasted entries matched nothing" — shared wording for the tool and the UI. */
export function unmatchedSummary(r: UnmatchedReport): string {
  const failed = r.unchecked ?? 0;
  const n = r.unmatched.length + (r.unmatchedMore ?? 0) - failed;
  const entries = (k: number) => k === 1 ? "1 pasted entry" : `${k} pasted entries`;
  return [
    n ? `${entries(n)} matched nothing.` : "",
    failed ? `${entries(failed)} could not be checked, because the request failed.` : "",
  ].filter(Boolean).join(" ");
}

/** Attach the report to a lookup result, adding nothing when every entry matched. */
export function withUnmatched(r: { articles: Article[]; error?: string }, report: UnmatchedReport): LookupResult {
  if (!report.unmatched.length) return r;
  return { ...r, ...report, unmatchedSummary: unmatchedSummary(report) };
}
