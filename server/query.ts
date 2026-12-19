import { ericDescTerm, ericKwTerm } from "./eric.js";
import { pmcKwTerm } from "./pmc-syntax.js";
import { ctKwTerm, ctMeshTerm } from "./trials.js";
import type { Source } from "./types.js";

export interface Pool {
  keywords: string[];
  mesh: string[];   // shared MeSH pool — feeds both PubMed and Trials
  eric: string[];   // ERIC descriptor pool
  queries: string[];    // assembled PubMed advanced-search snippets
  ericQueries: string[]; // assembled ERIC advanced-search snippets
  ctQueries: string[];   // assembled ClinicalTrials.gov advanced-search snippets
  // Assembled PubMed Central advanced-search snippets. Kept apart from
  // `queries`: PMC reads several PubMed tags ([pt], [ot]) as All Fields, so a
  // PubMed snippet is not a PMC snippet. Optional so that a pool saved before
  // PMC was a source still builds.
  pmcQueries?: string[];
}

export type KwFields = Record<string, string>; // term -> field tag (tiab/ti/ab/all, and body = full text, which only PMC can search)

/** The advanced-search snippets that belong to a source. */
export function sourceQueries(pool: Pool, target: Source): string[] {
  return (target === "eric" ? pool.ericQueries : target === "trials" ? pool.ctQueries : target === "pmc" ? pool.pmcQueries : pool.queries) ?? [];
}

function kwTerm(term: string, kwFields: KwFields, target: Source): string {
  const tag = kwFields[term] ?? "tiab";
  if (target === "eric") return ericKwTerm(term, tag);
  if (target === "trials") return ctKwTerm(term, tag);
  if (target === "pmc") return pmcKwTerm(term, tag);
  return `"${term}"[${pubmedKwTag(tag)}]`;
}

// PubMed has no abstract-only field: it silently reads [ab] as [All Fields]
// (esearch querytranslation, checked 2026-12-01), which BROADENS a term the
// user meant to narrow. The closest real field is Title/Abstract, so `ab` is
// emitted as [tiab]; lintQuery's `field-tag-widened` rule tells the user.
//
// `body` is the full-text tag, which only PubMed Central can search. PubMed
// holds no full text, so a keyword marked full text is searched there as
// [tiab]; lintQuery's `full-text-unavailable` rule tells the user.
// SHARED LOGIC (twin: index.html's page-global pubmedKwTag).
export function pubmedKwTag(tag: string): string {
  return tag === "ab" || tag === "body" ? "tiab" : tag;
}

function vocabTerm(term: string, target: Source): string {
  if (target === "eric") return ericDescTerm(term);
  if (target === "trials") return ctMeshTerm(term);
  // PubMed and PubMed Central share MeSH and the tag for it
  return `"${term}"[MeSH Terms]`;
}

// A pooled query snippet that's already a single fully-enclosing parenthesized
// group (e.g. built elsewhere as "(A OR B)") doesn't need re-wrapping — doing
// so anyway produces visible double parens "((A OR B))". Checks that the
// FIRST "(" doesn't close until the LAST character, i.e. the whole string is
// one group, not "(A) OR (B)" (which starts with "(" and ends with ")" too,
// but isn't a single enclosing unit and still needs the outer wrap).
export function isFullyWrapped(s: string): boolean {
  const t = s.trim();
  if (t.length < 2 || t[0] !== "(" || t[t.length - 1] !== ")") return false;
  let depth = 0;
  for (let i = 0; i < t.length; i++) {
    if (t[i] === "(") depth++;
    else if (t[i] === ")") { depth--; if (depth === 0) return i === t.length - 1; }
  }
  return false;
}

export function buildBooleanQuery(
  pool: Pool,
  kwFields: KwFields,
  opts: { kwOp?: "OR" | "AND"; vocabOp?: "OR" | "AND"; joinOp?: "AND" | "OR" },
  target: Source,
): string {
  const kwOp = opts.kwOp ?? "OR", vocabOp = opts.vocabOp ?? "OR", joinOp = opts.joinOp ?? "OR";
  const parts: string[] = [];
  if (pool.keywords.length) {
    const inner = pool.keywords.map(t => kwTerm(t, kwFields, target)).join(` ${kwOp} `);
    parts.push(pool.keywords.length > 1 ? `(${inner})` : inner);
  }
  // MeSH is shared by PubMed, PubMed Central and ClinicalTrials.gov; ERIC has its own descriptor pool.
  const vocab = target === "eric" ? pool.eric : pool.mesh;
  if (vocab.length) {
    const inner = vocab.map(t => vocabTerm(t, target)).join(` ${vocabOp} `);
    parts.push(vocab.length > 1 ? `(${inner})` : inner);
  }
  const queries = sourceQueries(pool, target);
  // Advanced-search snippets may contain their own AND/OR/NOT — always
  // parenthesize so the join operator can't rebind them. Skip the wrap only
  // when a single snippet is the entire query (nothing to protect against),
  // so a lone pooled query comes out paste-ready with no stray parens.
  const bareQuery = parts.length === 0 && queries.length === 1;
  queries.forEach(q => parts.push(bareQuery || isFullyWrapped(q) ? q : `(${q})`));
  return parts.join(` ${joinOp} `);
}

export interface FrameworkBucketDef { key: string; label: string; hint?: string }
export interface FrameworkDef {
  label: string;
  full: string;
  tag: string;
  blurb: string;
  buckets: FrameworkBucketDef[];
  custom?: boolean;
}

// All ten established frameworks the site offers, plus Custom (user-defined
// 1-6 concept groups). Data ported verbatim from index.html's FRAMEWORKS.
export const FRAMEWORKS: Record<string, FrameworkDef> = {
  PICO:    { label: "PICO",    full: "Population · Intervention · Comparison · Outcome", tag: "Clinical trials", blurb: "Workhorse for intervention questions with a measurable endpoint.", buckets: [{ key: "P", label: "Population" }, { key: "I", label: "Intervention" }, { key: "C", label: "Comparison" }, { key: "O", label: "Outcome" }] },
  PICOS:   { label: "PICOS",   full: "Population · Intervention · Comparison · Outcome · Study design", tag: "Systematic reviews", blurb: "PICO + study design as an explicit search element.", buckets: [{ key: "P", label: "Population" }, { key: "I", label: "Intervention" }, { key: "C", label: "Comparison" }, { key: "O", label: "Outcome" }, { key: "S", label: "Study design" }] },
  PECO:    { label: "PECO",    full: "Population · Exposure · Comparison · Outcome", tag: "Epidemiology", blurb: "Exposures rather than administered interventions.", buckets: [{ key: "P", label: "Population" }, { key: "E", label: "Exposure" }, { key: "C", label: "Comparison" }, { key: "O", label: "Outcome" }] },
  SPICE:   { label: "SPICE",   full: "Setting · Population · Intervention · Comparison · Evaluation", tag: "Services research", blurb: "Foregrounds context — where and for whom.", buckets: [{ key: "S", label: "Setting" }, { key: "P", label: "Population" }, { key: "I", label: "Intervention" }, { key: "C", label: "Comparison" }, { key: "E", label: "Evaluation" }] },
  CIMO:    { label: "CIMO",    full: "Context · Intervention · Mechanisms · Outcome", tag: "Realist synthesis", blurb: "Why something worked, not just whether.", buckets: [{ key: "C", label: "Context" }, { key: "I", label: "Intervention" }, { key: "M", label: "Mechanisms" }, { key: "O", label: "Outcome" }] },
  SPIDER:  { label: "SPIDER",  full: "Sample · Phenomenon · Design · Evaluation · Research Type", tag: "Qualitative", blurb: "Filters by methodology as well as topic.", buckets: [{ key: "S", label: "Sample" }, { key: "PI", label: "Phenomenon of Interest" }, { key: "D", label: "Design" }, { key: "E", label: "Evaluation" }, { key: "R", label: "Research Type" }] },
  PICo:    { label: "PICo",    full: "Population · phenomenon of Interest · Context", tag: "Qualitative, broad", blurb: "Simpler qualitative alternative to SPIDER.", buckets: [{ key: "P", label: "Population" }, { key: "I", label: "Phenomenon of Interest" }, { key: "C", label: "Context" }] },
  PCC:     { label: "PCC",     full: "Population · Concept · Context", tag: "Scoping reviews", blurb: "JBI-endorsed for mapping what is known.", buckets: [{ key: "P", label: "Population" }, { key: "Co", label: "Concept" }, { key: "Cx", label: "Context" }] },
  ECLIPSE: { label: "ECLIPSE", full: "Expectation · Client · Location · Impact · Professionals · Service", tag: "Policy & service", blurb: "Purpose-built for health policy and service management.", buckets: [{ key: "E", label: "Expectation" }, { key: "C", label: "Client group" }, { key: "L", label: "Location" }, { key: "I", label: "Impact" }, { key: "P", label: "Professionals" }, { key: "S", label: "Service" }] },
  PIRD:    { label: "PIRD",    full: "Population · Index test · Reference standard · Diagnosis", tag: "Diagnostic accuracy", blurb: "For diagnostic test accuracy reviews.", buckets: [{ key: "P", label: "Population" }, { key: "I", label: "Index test" }, { key: "R", label: "Reference standard" }, { key: "D", label: "Diagnosis" }] },
  Custom:  { label: "Custom",  full: "Build your own concept groups", tag: "Flexible", blurb: "Define your own buckets (1–6).", buckets: [{ key: "c1", label: "Concept 1" }, { key: "c2", label: "Concept 2" }, { key: "c3", label: "Concept 3" }], custom: true },
};

/**
 * The bucket definitions a framework query is built from. For the fixed
 * frameworks that is the catalogue entry. Custom is user-defined (1-6 concept
 * groups), so any bucket key the caller supplies beyond the three defaults is
 * honoured in the order given — otherwise terms placed in a fourth concept
 * would silently vanish from the query.
 */
export function frameworkBucketDefs(frameworkKey: string, buckets: Record<string, string[]>): FrameworkBucketDef[] {
  const fw = FRAMEWORKS[frameworkKey];
  if (!fw) throw new Error(`Unknown framework "${frameworkKey}"`);
  if (!fw.custom) return fw.buckets;
  const known = new Set(fw.buckets.map(b => b.key));
  return [...fw.buckets, ...Object.keys(buckets).filter(k => !known.has(k)).map(k => ({ key: k, label: k }))];
}

// buckets: bucket key -> term labels placed in that bucket. Each term's type
// (keyword / vocab / assembled-query) is resolved by pool membership, same
// as the website's FrameworkBuilder.
export function buildFrameworkQuery(
  frameworkKey: string,
  buckets: Record<string, string[]>,
  pool: Pool,
  kwFields: KwFields,
  target: Source,
): string {
  const defs = frameworkBucketDefs(frameworkKey, buckets);
  const activeQueries = sourceQueries(pool, target);
  const vocabPool = target === "eric" ? pool.eric : pool.mesh;

  return defs.map(b => {
    const terms = buckets[b.key] ?? [];
    if (!terms.length) return null;
    const vocab = terms.filter(t => vocabPool.includes(t));
    const kw = terms.filter(t => pool.keywords.includes(t));
    const qs = terms.filter(t => activeQueries.includes(t));
    const parts: string[] = [];
    if (kw.length) {
      const inner = kw.map(t => kwTerm(t, kwFields, target)).join(" OR ");
      parts.push(kw.length > 1 ? `(${inner})` : inner);
    }
    if (vocab.length) {
      const inner = vocab.map(t => vocabTerm(t, target)).join(" OR ");
      parts.push(vocab.length > 1 ? `(${inner})` : inner);
    }
    const bareQuery = parts.length === 0 && qs.length === 1;
    qs.forEach(q => parts.push(bareQuery || isFullyWrapped(q) ? q : `(${q})`));
    // A bucket with exactly one atomic part needs no outer grouping either —
    // only wrap when there's an internal OR to protect from the top-level AND.
    return parts.length > 1 ? `(${parts.join(" OR ")})` : (parts[0] ?? null);
  }).filter((x): x is string => x !== null).join("\nAND ");
}

/** A framework and the terms placed in its buckets — what framework mode builds from. */
export interface FrameworkSpec { key: string; buckets: Record<string, string[]> }

/**
 * The concepts of a framework that actually contribute to a query for this
 * pool and source: one entry per bucket holding at least one term the pool
 * still contains. Tuning rungs and leave-one-out use this to notice when
 * removing terms empties a bucket — at which point the whole concept drops out
 * of the AND and the query gets BROADER, which is not what "remove a term"
 * is supposed to measure.
 */
export function activeConcepts(
  framework: FrameworkSpec,
  pool: Pool,
  target: Source,
): Array<{ key: string; label: string; terms: string[] }> {
  const defs = frameworkBucketDefs(framework.key, framework.buckets);
  const queries = sourceQueries(pool, target);
  const vocab = target === "eric" ? pool.eric : pool.mesh;
  const live = new Set([...(pool.keywords ?? []), ...(vocab ?? []), ...(queries ?? [])]);
  return defs
    .map(b => ({ key: b.key, label: b.label, terms: (framework.buckets[b.key] ?? []).filter(t => live.has(t)) }))
    .filter(b => b.terms.length > 0);
}

// ── Recall validation: restrict a query to specific records ───────────────────
// SHARED LOGIC (twin: index.html's page-global idClause; fixtures in
// tests/fixtures/query-parity.json under `idClauseCases`).
//
// Recall validation asks "does my query retrieve the seed records it was built
// from?" The cheap way to answer it is one search per variant rather than one
// per seed: AND the query with a clause matching only the seed ids, and read
// back which ids survive.
//
// Each form was verified against the live API on 2026-07-30, with a negative
// control confirming a non-matching query returns zero rather than everything:
//   PubMed  (Q) AND (123[uid] OR 456[uid])
//   ERIC    (Q) AND (id:EJ123 OR id:EJ456)
//   Trials  (Q) AND AREA[NCTId](NCT123 OR NCT456)
// and for PubMed Central on 2026-12-18, the same way:
//   PMC     (Q) AND (123[uid] OR 456[pmid])
// A PMC record's own number is its PMCID without the letters: PMC123 is
// 123[uid], and PMC123[uid] finds nothing. A bare number is taken as a PMID,
// which PMC matches with [pmid], so seeds can be given either way.
// Getting this wrong doesn't error — it reports 0% recall, which reads as a
// catastrophically broken search rather than a broken clause. Hence the
// fixtures and the live check.
export function idClause(source: Source, ids: string[]): string {
  const clean = ids.map(s => String(s).trim()).filter(Boolean);
  if (!clean.length) return "";
  if (source === "eric")   return `(${clean.map(id => `id:${id}`).join(" OR ")})`;
  if (source === "trials") return `AREA[NCTId](${clean.join(" OR ")})`;
  if (source === "pmc") return `(${clean.map(id => /^pmc\d+$/i.test(id) ? `${id.slice(3)}[uid]` : `${id}[pmid]`).join(" OR ")})`;
  return `(${clean.map(id => `${id}[uid]`).join(" OR ")})`;
}

/** `query` restricted to `ids`. Returns "" when there's nothing to restrict. */
export function restrictToIds(source: Source, query: string, ids: string[]): string {
  const clause = idClause(source, ids);
  if (!clause) return "";
  if (!query.trim()) return clause;
  // The query may contain top-level ORs, so it always gets its own parens.
  return `(${query.replace(/\n/g, " ").trim()}) AND ${clause}`;
}

// ── Evidence gap map: one cell of a concept × concept matrix ──────────────────
// SHARED LOGIC (twin: index.html's page-global matrixCellQuery; fixtures under
// `matrixCellCases` in tests/fixtures/query-parity.json).
//
// A mapping/scoping review wants to know where the literature is thin: for every
// pair of concepts, how many records match BOTH. That's one count query per cell,
// so the cell query has to be minimal — no field lists, no sorting, just the
// intersection expressed in the source's own syntax.
//
// Deliberately NOT buildBooleanQuery with a two-term pool: that ORs same-kind
// terms together, which is the opposite of what a cell means. A cell is always
// an AND, whatever kinds the two concepts are.
export interface MatrixConcept {
  label: string;
  kind: "keyword" | "vocab";
}

export function matrixCellQuery(source: Source, a: MatrixConcept, b: MatrixConcept, kwFields: KwFields = {}): string {
  const one = (c: MatrixConcept) => c.kind === "vocab" ? vocabTerm(c.label, source) : kwTerm(c.label, kwFields, source);
  if (!a?.label?.trim() || !b?.label?.trim()) return "";
  // The diagonal is a concept against itself; counting the intersection of a
  // term with itself is just that term's own total, and doubling it up reads as
  // a mistake in an exported query.
  if (a.label === b.label && a.kind === b.kind) return one(a);
  return `${one(a)} AND ${one(b)}`;
}
