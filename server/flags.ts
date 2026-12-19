// Flags on a record that a reviewer should see before using it as a seed:
// retracted, a retraction notice, an expression-of-concern notice, withdrawn.
//
// PURE: a record in, flags out. Used by the record-returning tools, which add
// `flags` to a flagged record so a model need not read publication types to
// notice, and by the panel, which shows a badge on the card.
//
// WHAT IT CAN SEE. PubMed publication types, which the parser already keeps,
// and a stamp at the start of a title ("RETRACTED:", "WITHDRAWN:"), which
// publishers and Cochrane add. That is all:
//   - ERIC and ClinicalTrials.gov records do carry `pubtypes`, but none that
//     marks a retraction: ERIC's are document kinds ("Journal Articles",
//     "Reports - Research"), and a trial's are its study type and phase. ERIC's
//     API returned no records for publicationtype:retraction or
//     publicationtype:retracted (checked 2026-12-11). So records from these
//     two sources are flagged only by a title stamp. A trial's own "Withdrawn"
//     status is a registry status, shown on the card already, and is not a
//     flag here.
//   - An article that an expression of concern was published ABOUT is linked
//     from the notice in PubMed's comments/corrections, which the parser does
//     not read. Only the notice itself is flagged.
// So no flag is not a clean bill of health.
//
// SHARED LOGIC. The website has a behavioral twin (index.html's page-globals
// recordFlags / isPulled / pulledSummary / flagCoverageNote) and both run
// tests/fixtures/flags-parity.json. Change the fixture first, then both.
// withFlags, which shapes tool results, is MCP-only.
import type { Article, Source } from "./types.js";

export type FlagKind = "retracted" | "retraction-notice" | "concern-notice" | "withdrawn";

export interface RecordFlag {
  kind: FlagKind;
  /** bad: the record itself has been pulled. warn: worth a look before using it. */
  tone: "bad" | "warn";
  /** Short enough for a badge */
  label: string;
  /** One sentence a person can act on */
  message: string;
}

const FLAGS: Record<FlagKind, RecordFlag> = {
  retracted: {
    kind: "retracted", tone: "bad", label: "Retracted",
    message: "This publication has been retracted. Its indexing terms can still be harvested, but do not cite it as evidence.",
  },
  withdrawn: {
    kind: "withdrawn", tone: "bad", label: "Withdrawn",
    message: "The title is stamped as withdrawn. Check the record before using it as a seed.",
  },
  "retraction-notice": {
    kind: "retraction-notice", tone: "warn", label: "Retraction notice",
    message: "This record is the notice retracting another publication, not a study.",
  },
  "concern-notice": {
    kind: "concern-notice", tone: "warn", label: "Expression of concern",
    message: "This record is an expression of concern about another publication, not a study.",
  },
};

const BY_PUBTYPE: Record<string, FlagKind> = {
  "retracted publication": "retracted",
  "retraction of publication": "retraction-notice",
  "expression of concern": "concern-notice",
};

// "RETRACTED:", "RETRACTED ARTICLE:", "WITHDRAWN:" and "[Retracted]" at the start of a title
const TITLE_STAMP = /^\s*\[?\s*(retracted|withdrawn)(\s+(article|chapter|paper))?\s*[\]:]/i;

export function recordFlags(record: Partial<Pick<Article, "pubtypes" | "title">>): RecordFlag[] {
  const kinds = new Set<FlagKind>();
  for (const pt of record.pubtypes ?? []) {
    const kind = BY_PUBTYPE[pt.trim().toLowerCase()];
    if (kind) kinds.add(kind);
  }
  const stamp = TITLE_STAMP.exec(record.title ?? "")?.[1]?.toLowerCase();
  if (stamp === "retracted") kinds.add("retracted");
  if (stamp === "withdrawn") kinds.add("withdrawn");
  // Fixed order, worst first, whatever order the publication types came in
  return (Object.keys(FLAGS) as FlagKind[]).filter(k => kinds.has(k)).map(k => FLAGS[k]);
}

/**
 * What to tell a reader about a source whose records cannot be checked, so a
 * list with no badges is not read as a list with no retractions. null for
 * PubMed, where publication types are checked. PubMed Central is checked in
 * part: a record with a PubMed twin takes that record's publication types.
 */
export function flagCoverageNote(source: Source): string | null {
  if (source === "eric") {
    return "Retraction status is not checked for ERIC: its records do not say whether a publication has been retracted.";
  }
  if (source === "pmc") {
    return "Retraction status is checked for PubMed Central records that are also in PubMed, from PubMed's publication types. A record PubMed Central holds on its own is flagged only when its title is stamped.";
  }
  if (source === "trials") {
    return "Retraction status is not checked for ClinicalTrials.gov: a registration is not a publication, and a retracted paper reporting a trial is not marked here. A trial's own status, such as Withdrawn, is on its card.";
  }
  return null;
}

/** True when the record itself has been pulled, as opposed to being a notice about another. */
export const isPulled = (record: Partial<Pick<Article, "pubtypes" | "title">>): boolean =>
  recordFlags(record).some(f => f.tone === "bad");

/** "2 records are retracted or withdrawn." — shared wording for the tools and the panel. */
export function pulledSummary(records: Array<Partial<Pick<Article, "pubtypes" | "title">>>): string {
  const n = records.filter(isPulled).length;
  if (!n) return "";
  return n === 1 ? "1 record is retracted or withdrawn." : `${n} records are retracted or withdrawn.`;
}

/**
 * Adds `flags` to each flagged record and `flaggedSummary` to the result.
 * A result with nothing flagged is returned as it came, so its shape is unchanged.
 */
export function withFlags<R extends { articles: Article[] }>(result: R): R | (R & { flaggedSummary?: string }) {
  if (!result.articles?.some(a => recordFlags(a).length)) return result;
  const articles = result.articles.map(a => {
    const flags = recordFlags(a);
    return flags.length ? { ...a, flags: flags.map(({ kind, label, message }) => ({ kind, label, message })) } : a;
  });
  const summary = pulledSummary(result.articles);
  return summary ? { ...result, articles, flaggedSummary: summary } : { ...result, articles };
}
