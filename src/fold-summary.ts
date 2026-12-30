// The one line a folded panel shows: which source, what was asked, the
// headline result, how much is in the term pool, and anything the reader
// should not miss while the panel is shut.
//
// Pure, so the wording can be tested without a browser. Unlike a result view,
// this panel is a workspace, so the line follows its current state and not
// only the tool call that opened it.

export interface SummaryAlert {
  tone: "bad" | "warn";
  text: string;
}

export interface PanelSummary {
  /** The source, e.g. PubMed */
  label: string;
  /** What was asked for, e.g. Search: “burnout clinicians” */
  title: string;
  /** Headline results, most important first */
  facts: string[];
  /** Shown as badges, so they stand out on a folded panel */
  alerts: SummaryAlert[];
}

export interface PanelState {
  sourceLabel: string;
  /** What the vocabulary tab is called for this source: MeSH or Thesaurus */
  vocabLabel: string;
  mode: "search" | "advanced" | "paste" | "vocab";
  query: string;
  /** Records on the page now */
  shown: number;
  /** Records the search matched in all */
  total: number;
  page: number;
  loading: boolean;
  error: string;
  /** Records on the page that are retracted or withdrawn */
  pulled: number;
  /** Pasted entries that produced no record */
  unmatched: number;
  /** Pasted entries whose lookup failed. Not counted in `unmatched`. */
  unchecked?: number;
  /** Terms and snippets in the pool, all kinds together */
  poolSize: number;
  /** Seeds snowballed from, when the list shows a snowballing's candidates; 0 or absent otherwise */
  snowballSeeds?: number;
  /** The list shows what full text adds: PubMed Central records the PubMed search misses */
  fullText?: boolean;
}

export const NO_RESULTS = "No results found.";

const num = (n: number): string => Math.round(n).toLocaleString("en-US");
const count = (n: number, one: string, many: string = `${one}s`): string => `${num(n)} ${n === 1 ? one : many}`;
const shorten = (value: string, max = 70): string => (value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value);

function titleOf(s: PanelState): string {
  const query = s.query.trim();
  if (s.snowballSeeds) return `Snowball from ${count(s.snowballSeeds, "seed")}`;
  if (s.fullText) return "What full text adds";
  if (s.mode === "paste") return "Citation lookup";
  if (s.mode === "vocab") return `${s.vocabLabel} explorer`;
  if (query) return `Search: “${shorten(query)}”`;
  return s.mode === "advanced" ? "Advanced search" : "No search yet";
}

export function summarize(s: PanelState): PanelSummary {
  const facts: string[] = [];
  const alerts: SummaryAlert[] = [];
  const hasRecords = s.mode !== "vocab" && s.shown > 0;

  if (s.loading) {
    facts.push(s.mode === "paste" ? "looking up…" : "searching…");
  } else if (hasRecords) {
    // A lookup's total is the records it found; a search's is everything matched.
    facts.push(count(Math.max(s.total, s.shown), s.snowballSeeds ? "candidate" : s.fullText ? "added record" : "record"));
    if (!s.snowballSeeds && s.mode !== "paste" && s.page > 1) facts.push(`page ${num(s.page)}`);
  }
  if (s.poolSize > 0) facts.push(`pool: ${count(s.poolSize, "term")}`);

  if (!s.loading && s.error) {
    alerts.push(s.error === NO_RESULTS ? { tone: "warn", text: "Nothing found" } : { tone: "bad", text: "Failed" });
  }
  if (hasRecords && !s.loading && s.pulled > 0) alerts.push({ tone: "bad", text: `${num(s.pulled)} retracted` });
  if (!s.snowballSeeds && s.mode === "paste" && s.unmatched > 0) alerts.push({ tone: "warn", text: `${num(s.unmatched)} not matched` });
  if (!s.snowballSeeds && s.mode === "paste" && s.unchecked) alerts.push({ tone: "warn", text: `${num(s.unchecked)} not checked` });

  return { label: s.sourceLabel, title: titleOf(s), facts, alerts };
}
