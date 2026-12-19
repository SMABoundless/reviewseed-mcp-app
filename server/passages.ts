// Where a full-text keyword matched in a PubMed Central article: the few
// passages around it, read from the article's own XML.
//
// SHARED LOGIC. The website has a twin of everything in this file as
// page-globals in its index.html (PASSAGES_PER_TERM, PASSAGE_REACH,
// fullTextTermsIn, termPattern, jatsBlocks, jatsPassages, passagesNote). Both
// run tests/fixtures/passages-parity.json. Change the fixture first, then both
// copies.
//
// Everything here is pure: the XML is fetched elsewhere (server/pmc.ts here,
// the page's own fetch on the website), one article at a time and only when a
// reader asks. NCBI gives out an article's text only when its publisher
// allows it; otherwise the XML carries a comment saying so, and this reports
// that instead of a passage. The text is read with a small tag walker and not
// an XML parser, so the two repos find the same passages.

/** At most this many passages are shown for one keyword, the first in the article. */
export const PASSAGES_PER_TERM = 3;
/** Characters of context kept either side of a match, cut back to a whole word. */
export const PASSAGE_REACH = 160;

export type PassageStatus = "ok" | "not-allowed" | "no-text";

export interface Passage {
  /** The keyword, as it was searched */
  term: string;
  /** The title of the section it is in; "Figure or table caption"; or "" before any titled section */
  section: string;
  before: string;
  /** The words matched, as the article writes them */
  match: string;
  after: string;
}

export interface PassageFacts {
  status: PassageStatus;
  terms: string[];
  /** How often each keyword occurs in the text read */
  counts: Record<string, number>;
  passages: Passage[];
  /** Keywords not found in the text read */
  notFound: string[];
}

// PubMed Central's full-text tags: [body] is the article body, and [tw] is
// full text there too (it is not PubMed's Text Word)
const FULL_TEXT_TAG = /^(body|tw|body - all words|text word)(:~\d+)?$/i;

/** The keywords a query searches in full text, each once, in the order written. */
export function fullTextTermsIn(query: string): string[] {
  const out: string[] = [];
  for (const m of String(query ?? "").matchAll(/(?:"([^"]+)"|([^\s()"[\]]+))\s*\[([^\]]+)\]/g)) {
    if (!FULL_TEXT_TAG.test(m[3].trim())) continue;
    const term = (m[1] ?? m[2]).trim().replace(/\s+/g, " ");
    if (/[\p{L}\p{N}]/u.test(term) && !out.some(t => t.toLowerCase() === term.toLowerCase())) out.push(term);
  }
  return out;
}

const DASHES = "\\s\\-\\u2010\\u2011\\u2012\\u2013\\u2014";

/**
 * A keyword as a pattern: any case, spaces and hyphens alike between words,
 * a trailing * for any ending, and whole words otherwise.
 */
export function termPattern(term: string): RegExp {
  const t = term.trim();
  const words = t.split(new RegExp(`[${DASHES}]+`, "u")).filter(Boolean);
  const body = words.map(w => {
    const core = w.replace(/\*+$/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return core + (/\*$/.test(w) ? "[\\p{L}\\p{N}]*" : "");
  }).join(`[${DASHES}]+`);
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}${/\*$/.test(t) ? "" : "(?![\\p{L}\\p{N}])"}`, "giu");
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };
function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, e: string) => {
    if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? whole;
    const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    try { return String.fromCodePoint(code); } catch { return whole; }
  });
}
// Tags that end a line of text become a space; the rest (italics, links,
// subscripts) are dropped, so H<sub>2</sub>O reads H2O
const BREAKS = /<\/?(p|list-item|list|title|label|caption|table|tr|td|th|break|disp-quote|def-item|term|def)\b[^>]*>/gi;
const clean = (s: string): string => decode(s.replace(BREAKS, " ").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();

// The paragraphs of one part of an article (its body, or the figures kept
// after it), each with the title of the section it is in; `fallback` names a
// paragraph that is in no titled section
function walk(part: string, fallback: string): { section: string; text: string }[] {
  const blocks: { section: string; text: string }[] = [];
  const secs: string[] = [];
  let caption = 0, depth = 0, start = 0, titleStart = -1, captionTitle = -1;
  for (const m of part.matchAll(/<(\/?)([A-Za-z][\w:.-]*)[^>]*?(\/?)>/g)) {
    const [whole, closing, name, self] = m;
    if (self) continue;
    const at = m.index ?? 0;
    const n = name.toLowerCase();
    if (n === "sec") {
      if (closing) secs.pop(); else secs.push("");
    } else if (n === "caption") {
      caption = Math.max(0, caption + (closing ? -1 : 1));
    } else if (n === "title" && caption > 0 && depth === 0) {
      // A caption's own title ("Wheeze by age") is text the search reads
      if (!closing) captionTitle = at + whole.length;
      else if (captionTitle >= 0) {
        const text = clean(part.slice(captionTitle, at));
        if (text) blocks.push({ section: "Figure or table caption", text });
        captionTitle = -1;
      }
    } else if (n === "title" && caption === 0 && depth === 0 && secs.length > 0) {
      if (!closing) titleStart = at + whole.length;
      else if (titleStart >= 0) {
        if (!secs[secs.length - 1]) secs[secs.length - 1] = clean(part.slice(titleStart, at));
        titleStart = -1;
      }
    } else if (n === "p") {
      if (!closing) {
        if (depth++ === 0) start = at + whole.length;
      } else if (depth > 0 && --depth === 0) {
        const text = clean(part.slice(start, at));
        const titled = secs.filter(Boolean);
        if (text) blocks.push({ section: caption > 0 ? "Figure or table caption" : titled.length ? titled[titled.length - 1] : fallback, text });
      }
    }
  }
  return blocks;
}

/**
 * The text PubMed Central's full-text search reads, in the order of the
 * article: its title, abstract, keywords, the paragraphs of its body, and the
 * captions of figures and tables kept after the body. Each block carries the
 * part or section it comes from. The reference list is left out, as
 * PubMed Central's [body] search leaves it out (checked 2026-12-19: a word
 * found only in an article's references does not retrieve it, and words found
 * only in its abstract or keywords do). Null when the XML has no body.
 */
export function jatsBlocks(xml: string): { section: string; text: string }[] | null {
  const open = xml.search(/<body[\s>]/);
  if (open < 0) return null;
  const close = xml.indexOf("</body>", open);
  const front = xml.slice(0, open);
  const blocks: { section: string; text: string }[] = [];
  const title = /<article-title[^>]*>([\s\S]*?)<\/article-title>/.exec(front);
  if (title && clean(title[1])) blocks.push({ section: "Title", text: clean(title[1]) });
  // A structured abstract's headings (Background, Methods) are left out of
  // its text, and each of its paragraphs is a block of its own
  for (const a of front.matchAll(/<abstract\b[^>]*>([\s\S]*?)<\/abstract>/g)) {
    blocks.push(...walk(a[1], "Abstract").map(b => ({ section: "Abstract", text: b.text })));
  }
  const kwds = [...front.matchAll(/<kwd(?:\s[^>]*)?>([\s\S]*?)<\/kwd>/g)].map(k => clean(k[1])).filter(Boolean);
  if (kwds.length) blocks.push({ section: "Keywords", text: kwds.join("; ") });
  blocks.push(...walk(xml.slice(open, close < 0 ? xml.length : close), ""));
  const floats = close < 0 ? null : /<floats-group\b[^>]*>([\s\S]*?)<\/floats-group>/.exec(xml.slice(close));
  if (floats) blocks.push(...walk(floats[1], "Figure or table"));
  return blocks;
}

function before(text: string, at: number): string {
  const from = at - PASSAGE_REACH;
  if (from <= 0) return text.slice(0, at);
  const s = text.slice(from, at);
  const space = s.indexOf(" ");
  return `…${space >= 0 ? s.slice(space + 1) : s}`;
}
function after(text: string, end: number): string {
  const to = end + PASSAGE_REACH;
  if (to >= text.length) return text.slice(end);
  const s = text.slice(end, to);
  const space = s.lastIndexOf(" ");
  return `${space >= 0 ? s.slice(0, space) : s}…`;
}

/**
 * Where each keyword occurs in an article's XML (efetch db=pmc): how often,
 * and the first few passages, at most one a paragraph for each keyword.
 */
export function jatsPassages(xml: string, terms: string[]): PassageFacts {
  const counts: Record<string, number> = Object.fromEntries(terms.map(t => [t, 0]));
  if (/does not allow downloading of the full text/i.test(xml)) {
    return { status: "not-allowed", terms, counts, passages: [], notFound: [] };
  }
  const blocks = jatsBlocks(xml);
  if (!blocks || blocks.length === 0) return { status: "no-text", terms, counts, passages: [], notFound: [] };
  const passages: Passage[] = [];
  for (const term of terms) {
    const pattern = termPattern(term);
    let shown = 0;
    for (const b of blocks) {
      let first = true;
      for (const m of b.text.matchAll(pattern)) {
        counts[term]++;
        if (!first || shown >= PASSAGES_PER_TERM) continue;
        first = false;
        shown++;
        const at = m.index ?? 0;
        passages.push({ term, section: b.section, before: before(b.text, at), match: m[0], after: after(b.text, at + m[0].length) });
      }
    }
  }
  return { status: "ok", terms, counts, passages, notFound: terms.filter(t => counts[t] === 0) };
}

const list = (items: string[]): string =>
  items.length <= 2 ? items.join(" and ") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

/** What the reader should be told beside the passages; "" when there is nothing to add. */
export function passagesNote(f: Pick<PassageFacts, "status" | "terms" | "notFound">): string {
  if (f.terms.length === 0) return "The search has no keyword searched in full text, so there is no passage to show.";
  if (f.status === "not-allowed") return "The publisher does not let PubMed Central give out this article's text, so the passage cannot be shown here. Open the article to read it.";
  if (f.status === "no-text") return "PubMed Central gives out no body text for this article (it may hold only a scanned copy or a PDF), so the passage cannot be shown here. Open the article to read it.";
  if (f.notFound.length === 0) return "";
  return `${list(f.notFound.map(t => `"${t}"`))} ${f.notFound.length === 1 ? "was" : "were"} not found in the text PubMed Central gives out. ` +
    "The match may be in a table or in supplementary material, or PubMed Central may have matched another form of the word.";
}
