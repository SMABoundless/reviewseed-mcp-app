// Search lint + PRESS self-audit (docs/REPORTS-ROADMAP.md §3.10).
//
// SHARED LOGIC. The website has a behavioral twin (index.html's page-global
// lintQuery / LINT_RULES) and both run tests/fixtures/lint-parity.json. The rule
// catalogue is also pinned in the generated shared-surface.json so the two apps
// can never disagree about which rules exist or what severity they carry.
//
// PURE and offline: string and pool inspection only.
//
// DESIGN RULE, and the reason this file is shorter than it could be: every check
// here must be one a librarian would agree with on sight. A search strategy goes
// to peer review, so a false positive costs the user credibility — worse than a
// missed check. Anything requiring data we don't have offline (heading
// redundancy needs the MeSH hierarchy; whether a limit is *justified* needs a
// human) is reported as NOT CHECKED rather than guessed at.
import { PMC_FULL_TEXT_ALIASES, PMC_UNSUPPORTED_TAGS } from "./pmc-syntax.js";
import type { KwFields, Pool } from "./query.js";
import type { Source } from "./types.js";

/** PRESS 2015 groups its checklist into six domains; findings map onto them. */
export type PressDomain =
  | "translation"     // 1. Translation of the research question
  | "operators"       // 2. Boolean and proximity operators
  | "subject-headings"// 3. Subject headings
  | "text-word"       // 4. Text word searching
  | "syntax"          // 5. Spelling, syntax and line numbers
  | "limits";         // 6. Limits and filters

export type Severity = "error" | "warning" | "info";

export interface LintRule {
  id: string;
  domain: PressDomain;
  severity: Severity;
  title: string;
}

export const PRESS_DOMAINS: Array<{ key: PressDomain; label: string }> = [
  { key: "translation", label: "Translation of the research question" },
  { key: "operators", label: "Boolean and proximity operators" },
  { key: "subject-headings", label: "Subject headings" },
  { key: "text-word", label: "Text word searching" },
  { key: "syntax", label: "Spelling, syntax and line numbers" },
  { key: "limits", label: "Limits and filters" },
];

export const LINT_RULES: LintRule[] = [
  { id: "unbalanced-parentheses", domain: "syntax", severity: "error", title: "Parentheses don't balance" },
  { id: "unbalanced-quotes", domain: "syntax", severity: "error", title: "Quotation marks don't balance" },
  { id: "empty-group", domain: "syntax", severity: "error", title: "Empty parenthesised group" },
  { id: "dangling-operator", domain: "operators", severity: "error", title: "Query begins or ends with an operator" },
  { id: "lowercase-operator", domain: "operators", severity: "warning", title: "Lowercase Boolean operator" },
  { id: "mixed-operators-ungrouped", domain: "operators", severity: "warning", title: "AND and OR mixed without parentheses" },
  { id: "not-operator", domain: "operators", severity: "warning", title: "NOT can remove relevant records" },
  { id: "truncation-in-phrase", domain: "text-word", severity: "warning", title: "Truncation inside a quoted phrase" },
  { id: "field-tag-noop", domain: "text-word", severity: "warning", title: "Field tag does nothing on this source" },
  { id: "field-tag-widened", domain: "text-word", severity: "warning", title: "Field tag widened on this source" },
  { id: "full-text-unavailable", domain: "text-word", severity: "warning", title: "Full text can only be searched in PubMed Central" },
  { id: "pmc-field-tag", domain: "syntax", severity: "warning", title: "Field tag means something else in PubMed Central" },
  { id: "pmc-reference-lists", domain: "text-word", severity: "warning", title: "Term is also searched in reference lists" },
  { id: "hyphenated-term", domain: "text-word", severity: "info", title: "Hyphenated term may need spelling variants" },
  { id: "very-short-keyword", domain: "text-word", severity: "info", title: "Very short keyword" },
  { id: "stopword-in-phrase", domain: "text-word", severity: "info", title: "Stopword inside a quoted phrase" },
  { id: "no-controlled-vocabulary", domain: "subject-headings", severity: "info", title: "No subject headings used" },
  { id: "no-keywords", domain: "translation", severity: "info", title: "No free-text terms used" },
  { id: "limits-need-justification", domain: "limits", severity: "info", title: "Applied limits need a stated rationale" },
];

const RULE = new Map(LINT_RULES.map(r => [r.id, r]));

/** What this linter cannot determine offline. Reported, never guessed. */
export const LINT_NOT_CHECKED = [
  "Whether a pooled heading is already covered by exploding a broader one — that needs the MeSH/ERIC hierarchy, so use the vocabulary landscape or the evidence gap map.",
  "Whether an applied limit is justified for this question — PRESS asks for a rationale, which only you can supply.",
  "Spelling of individual terms, and whether British/American variants are both present.",
  "Whether the concepts themselves match the research question — the first PRESS domain is a human judgement.",
];

export interface LintFinding {
  rule: string;
  domain: PressDomain;
  severity: Severity;
  title: string;
  detail: string;
  /** The specific term or fragment at fault, when there is one. */
  subject?: string;
}

export interface LintInput {
  source: Source;
  query: string;
  pool?: Pool;
  kwFields?: KwFields;
  /** Human-readable limits already applied, as the protocol reports them. */
  filterSummary?: string[];
}

export interface LintResult {
  findings: LintFinding[];
  counts: { error: number; warning: number; info: number };
  byDomain: Array<{ domain: PressDomain; label: string; findings: LintFinding[] }>;
  notChecked: string[];
  clean: boolean;
}

// PubMed drops stopwords from a phrase search, so a quoted phrase containing one
// can match text where the connecting word differs. Kept deliberately short:
// every entry here produces a user-visible note, and a long list would bury the
// findings that matter.
const STOPWORDS = new Set(["a", "an", "the", "of", "in", "on", "for", "with", "to", "and", "or"]);

/** Strip quoted spans so operator/paren checks don't trip over quoted content. */
const outsideQuotes = (q: string): string => q.replace(/"[^"]*"/g, '""');

/**
 * How many parenthesis levels (the top level included) hold both an AND and an
 * OR directly, with no inner parentheses separating them. Only uppercase
 * operators count — a lowercase one is reported by its own rule — and field
 * tags in [brackets] are skipped so a tag's words can't read as operators.
 */
function mixedOperatorGroups(bare: string): number {
  const s = bare.replace(/\[[^\]]*\]/g, " ");
  const stack: Array<{ and: boolean; or: boolean }> = [{ and: false, or: false }];
  let mixed = 0;
  const close = () => { const g = stack.pop(); if (g && g.and && g.or) mixed++; };
  for (const tok of s.match(/\(|\)|[^\s()]+/g) ?? []) {
    if (tok === "(") stack.push({ and: false, or: false });
    else if (tok === ")") { if (stack.length > 1) close(); }
    else if (tok === "AND") stack[stack.length - 1].and = true;
    else if (tok === "OR") stack[stack.length - 1].or = true;
  }
  while (stack.length) close();
  return mixed;
}

// The one NOT that is a published, validated convention: Cochrane's exclusion of
// records indexed for animals but not humans. It only removes records positively
// indexed as animal-only, so it is not the recall risk the NOT rule warns about.
const SAFE_ANIMAL_NOT = /\bNOT\s*\(+\s*animals\s*\[(?:mh|mesh[^\]]*)\]\s+NOT\s+humans\s*\[(?:mh|mesh[^\]]*)\]\s*\)+/gi;

/**
 * Terms in a PubMed Central query that carry no field tag, or carry All Fields.
 * PMC searches such a term in every article's reference list as well, so an
 * article that only cites a paper on the topic is retrieved.
 *
 * The query is cut at parentheses and uppercase operators. A piece that ends
 * in a [tag] is fielded as a whole, as PMC reads it ("heart attack[tiab]" is
 * one tagged phrase). A piece with no tag at its end is reported, quoted
 * phrases by their text. Deliberately conservative: a piece that mixes an
 * untagged and a tagged term with no operator between them is let through.
 */
function pmcReferenceListTerms(q: string): string[] {
  const phrases: string[] = [];
  const isAll = (tag: string) => /^\[\s*all(\s+fields)?\s*\]$/i.test(tag.trim());
  const marked = q.replace(/"([^"]*)"(\s*\[[^\]]*\])?/g, (_m, phrase: string, tag?: string) => {
    if (tag && !isAll(tag)) return " \u0001T ";
    phrases.push(phrase);
    return ` \u0001${phrases.length - 1}\u0001 `;
  });
  const out: string[] = [];
  const add = (t: string) => { const v = t.trim(); if (v && !out.includes(v)) out.push(v); };
  for (const piece of marked.split(/[()]|\b(?:AND|OR|NOT)\b/)) {
    const p = piece.trim();
    if (!p) continue;
    const tag = p.match(/\[[^\]]*\]\s*$/)?.[0];
    if (tag && !isAll(tag)) continue;
    const text = p.replace(/\[[^\]]*\]/g, " ");
    for (const m of text.matchAll(/\u0001(\d+)\u0001/g)) add(phrases[Number(m[1])]);
    add(text.replace(/\u0001\d+\u0001|\u0001T/g, " ").replace(/\s+/g, " "));
  }
  return out;
}

function push(out: LintFinding[], id: string, detail: string, subject?: string): void {
  const r = RULE.get(id);
  if (!r) return;
  out.push({ rule: r.id, domain: r.domain, severity: r.severity, title: r.title, detail, ...(subject ? { subject } : {}) });
}

export function lintQuery(input: LintInput): LintResult {
  const { source, query, pool, kwFields = {}, filterSummary = [] } = input;
  const q = (query || "").replace(/\n/g, " ").trim();
  const out: LintFinding[] = [];

  // ── Syntax: unambiguous, and each one breaks or silently mis-groups a search ──
  const quotes = (q.match(/"/g) || []).length;
  if (quotes % 2 !== 0) {
    push(out, "unbalanced-quotes", `The query contains ${quotes} quotation marks. An unclosed phrase makes the rest of the query part of that phrase.`);
  }
  const bare = outsideQuotes(q);
  let depth = 0, negative = false;
  for (const ch of bare) {
    if (ch === "(") depth++;
    else if (ch === ")") { depth--; if (depth < 0) { negative = true; break; } }
  }
  if (negative || depth !== 0) {
    push(out, "unbalanced-parentheses", negative
      ? "A closing parenthesis appears before its opening one."
      : `${Math.abs(depth)} parenthes${Math.abs(depth) === 1 ? "is is" : "es are"} left unclosed.`);
  }
  if (/\(\s*\)/.test(bare)) {
    push(out, "empty-group", "An empty () group is either a leftover or a term that failed to render.");
  }

  // ── Operators ──
  if (q) {
    const dangling = bare.match(/^\s*(AND|OR|NOT)\b/i) || bare.match(/\b(AND|OR|NOT)\s*$/i);
    if (dangling) push(out, "dangling-operator", `The query starts or ends with "${dangling[1]}", so one side of it is missing.`);
    // Our builders always emit uppercase; a lowercase operator means a pasted
    // snippet. PubMed tolerates it, Ovid and Embase.com do not.
    const lower = bare.match(/(?:^|\s)(and|or|not)(?=\s)/);
    if (lower) {
      push(out, "lowercase-operator", `"${lower[1]}" reads as an operator here. PubMed accepts lowercase; Ovid and Embase.com treat it as a search term. Uppercase it before translating this strategy.`, lower[1]);
    }
  }

  // Only meaningful when the parentheses balance; otherwise the levels are
  // themselves in doubt and the syntax error is the finding.
  if (q && !negative && depth === 0) {
    const mixed = mixedOperatorGroups(bare);
    if (mixed) {
      push(out, "mixed-operators-ungrouped", `${mixed === 1 ? "One group mixes" : `${mixed} groups mix`} AND and OR at the same level with no parentheses between them. PubMed applies operators strictly left to right, and other platforms use their own order (Web of Science applies AND before OR; Scopus applies OR before AND), so the same string can run as different searches. Add parentheses to say which you mean.`);
    }
  }
  if (q) {
    const nots = (bare.replace(SAFE_ANIMAL_NOT, " ").match(/\bNOT\b/g) || []).length;
    if (nots) {
      push(out, "not-operator", `The query uses NOT ${nots === 1 ? "once" : `${nots} times`}. NOT removes every record that mentions the excluded term, including relevant records that mention both. PRESS asks reviewers to check each one; consider whether the exclusion is safer applied at screening.`);
    }
  }

  // ── PubMed Central: tags it does not have, and terms it reads more widely ──
  // PMC rejects nothing. A tag it lacks is searched as All Fields, and a term
  // with no tag is searched in reference lists too, both without a word. Each
  // tag here was run against PMC on 2026-12-18 (see pmc-syntax.ts).
  if (source === "pmc" && q) {
    const tags = new Set<string>();
    for (const m of bare.matchAll(/\[([^\]]+)\]/g)) tags.add(m[1].trim().toLowerCase().replace(/:noexp$/, ""));
    for (const tag of tags) {
      if (PMC_UNSUPPORTED_TAGS[tag]) {
        push(out, "pmc-field-tag", `PubMed Central has no ${PMC_UNSUPPORTED_TAGS[tag]} field. It reads [${tag}] as All Fields without saying so, which searches the whole record and its reference list. Remove the clause, or replace it with a field PubMed Central has.`, tag);
      } else if (PMC_FULL_TEXT_ALIASES.has(tag)) {
        push(out, "pmc-field-tag", `In PubMed, [${tag}] searches the title, abstract and indexing. In PubMed Central it searches the full text of the article. If that is what you want, [body] says so plainly; otherwise use [tiab].`, tag);
      }
    }
    const loose = pmcReferenceListTerms(q);
    if (loose.length) {
      const shown = loose.slice(0, 5).map(t => `"${t}"`).join(", ") + (loose.length > 5 ? ` and ${loose.length - 5} more` : "");
      push(out, "pmc-reference-lists", `${shown} ${loose.length === 1 ? "has" : "have"} no field tag, or the All Fields tag. PubMed Central then also searches every article's reference list, so an article that only cites a paper on the topic is retrieved. Tag ${loose.length === 1 ? "it" : "each"} [tiab] for title and abstract, or [body] for the full text.`, loose[0]);
    }
  }

  // ── Text words ──
  // Neither phrase check holds for PubMed Central, so neither runs there: it
  // expands a wildcard inside a quoted phrase ("photovoic*"[body] found the
  // plural too) and it does not drop stopwords ("quality for life"[tiab] found
  // 4 records where "quality of life"[tiab] found 225,994; both 2026-12-18).
  for (const m of source === "pmc" ? [] : q.matchAll(/"([^"]*)"/g)) {
    const phrase = m[1];
    if (phrase.includes("*")) {
      push(out, "truncation-in-phrase", `PubMed and ERIC do not expand a wildcard inside a quoted phrase, so "${phrase}" is searched literally. Truncate an unquoted single word instead, or list the variants.`, phrase);
    }
    const stop = phrase.toLowerCase().split(/\s+/).find(w => STOPWORDS.has(w));
    if (stop && phrase.trim().includes(" ")) {
      push(out, "stopword-in-phrase", `PubMed ignores stopwords inside a phrase, so "${phrase}" can also match text where "${stop}" is a different word. Usually harmless; worth checking if the phrase depends on it.`, phrase);
    }
  }

  for (const term of pool?.keywords ?? []) {
    if (term.includes("-")) {
      push(out, "hyphenated-term", `"${term}" is hyphenated. Databases treat hyphens inconsistently — consider adding the closed and spaced forms too.`, term);
    }
    if (term.trim().length <= 2) {
      push(out, "very-short-keyword", `"${term}" is very short and will match far more than intended, or be dropped outright.`, term);
    }
    // Documented divergence, not a guess: ClinicalTrials.gov has no
    // abstract-only field, so the `ab` tag has nothing to restrict to.
    if (source === "trials" && kwFields[term] === "ab") {
      push(out, "field-tag-noop", `"${term}" is tagged abstract-only, which ClinicalTrials.gov has no field for — the term ends up searching everything.`, term);
    }
    // PubMed has no abstract-only field either, and reads [ab] as All Fields,
    // so the query builders emit [tiab] instead (pubmedKwTag in query.ts).
    if ((source === "pubmed" || source === "pmc") && kwFields[term] === "ab") {
      push(out, "field-tag-widened", `"${term}" is tagged abstract-only, but ${source === "pmc" ? "PubMed Central" : "PubMed"} has no abstract-only field and would read [ab] as All Fields — the term is searched as [tiab] (title or abstract) instead.`, term);
    }
    // Full text is a PubMed Central field. Elsewhere the term is still
    // searched, in the nearest thing the source has.
    if (source !== "pmc" && kwFields[term] === "body") {
      const where = source === "pubmed" ? "PubMed holds no full text, so the term is searched as [tiab] (title or abstract)"
        : source === "eric" ? "ERIC's search does not reach full text, so the term is searched in the title and description"
        : "ClinicalTrials.gov has no such field, so the term is searched across the whole registration";
      push(out, "full-text-unavailable", `"${term}" is marked for full-text searching, which only PubMed Central offers. ${where}.`, term);
    }
  }

  // ── Translation and subject headings ──
  const kwCount = pool?.keywords?.length ?? 0;
  const vocabCount = (pool?.mesh?.length ?? 0) + (pool?.eric?.length ?? 0);
  if (pool && kwCount + vocabCount > 0) {
    if (vocabCount === 0) {
      push(out, "no-controlled-vocabulary", `${source === "eric" ? "ERIC Thesaurus descriptors" : "MeSH headings"} would add precision and survive rephrasing. Free-text-only is a defensible choice — PRESS asks that it be a choice.`);
    }
    if (kwCount === 0) {
      push(out, "no-keywords", "Headings alone miss records that aren't indexed yet, which skews against recent work. Free-text terms cover that gap.");
    }
  }

  // ── Limits ──
  if (filterSummary.length) {
    push(out, "limits-need-justification", `${filterSummary.length} limit${filterSummary.length === 1 ? "" : "s"} applied (${filterSummary.join("; ")}). PRESS asks for the rationale to be stated, and for language or date limits especially to be defended.`);
  }

  const order: Severity[] = ["error", "warning", "info"];
  out.sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity) || a.rule.localeCompare(b.rule) || (a.subject ?? "").localeCompare(b.subject ?? ""));

  return {
    findings: out,
    counts: {
      error: out.filter(f => f.severity === "error").length,
      warning: out.filter(f => f.severity === "warning").length,
      info: out.filter(f => f.severity === "info").length,
    },
    byDomain: PRESS_DOMAINS.map(d => ({ domain: d.key, label: d.label, findings: out.filter(f => f.domain === d.key) })),
    notChecked: [...LINT_NOT_CHECKED],
    clean: out.length === 0,
  };
}
