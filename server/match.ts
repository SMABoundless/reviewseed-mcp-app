import type { Article } from "./types.js";

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Whole-word/phrase match, not naive substring — otherwise a pool term like
// "pain" would falsely match "Spain" or "painful" in a title/abstract.
//
// Boundaries are applied per-edge rather than with a blanket \b: \b asserts a
// WORD boundary, which can never hold next to punctuation, so a term like
// "(+)-morphine" (PubMed author keywords are full of chemical names like this)
// would match nothing at all. Assert "not preceded/followed by a word char"
// only on edges that are themselves word chars — equivalent to \b there, and
// correctly unconstrained on punctuation edges.
//
// A "*" that follows a word character is truncation, as PubMed and ERIC read
// it: "acceptab*" stands for acceptable, acceptability and so on, also inside
// a phrase ("organ transplant*"). It becomes "any further word characters",
// and the edge it sits on needs no boundary. Without this a truncated term was
// never credited, since the "*" was matched as a literal character. A "*"
// anywhere else stays literal.
function containsWholeWord(haystack: string, term: string): boolean {
  const left = /^\w/.test(term) ? "(?<!\\w)" : "";
  const right = /\w$/.test(term) ? "(?!\\w)" : "";
  const body = term.split(/(?<=\w)\*+/).map(escapeRegExp).join("\\w*");
  return new RegExp(`${left}${body}${right}`, "i").test(haystack);
}

// Which of the caller's own pool terms actually triggered a given result —
// otherwise, for an OR-heavy Boolean/framework query, the only way to know
// why a record matched is to cross-reference its full mesh/eric/keyword
// arrays by hand. Vocabulary terms (MeSH headings, ERIC descriptors, author
// keywords) match on exact (case-insensitive) membership; anything else is
// treated as a free-text keyword and checked as a whole-word/phrase match in
// the title, the abstract or an author keyword, since a pooled keyword's
// `[tiab]`/`title:`/etc. field tag means it was searched as free text, not
// necessarily present in structured metadata fields.
//
// Author keywords are free text too: PubMed's [tiab] searches them along with
// the title and abstract, so "trust" finds a record whose only mention is the
// keyword "zero trust architecture". Each field is tested on its own, so a
// phrase cannot match across the end of one and the start of the next.
export function matchedVia(article: Article, terms: string[]): string[] {
  const mesh = new Set(article.mesh.map(t => t.toLowerCase()));
  const eric = new Set(article.eric.map(t => t.toLowerCase()));
  const keywords = new Set(article.keywords.map(t => t.toLowerCase()));
  const freeText = [article.title, article.abstract, ...article.keywords];
  return terms.filter(term => {
    const t = term.toLowerCase();
    return mesh.has(t) || eric.has(t) || keywords.has(t) || freeText.some(text => containsWholeWord(text, term));
  });
}

export function withMatchedVia<T extends Article>(articles: T[], terms?: string[]): Array<T & { matchedVia?: string[] }> {
  if (!terms?.length) return articles;
  return articles.map(a => ({ ...a, matchedVia: matchedVia(a, terms) }));
}
