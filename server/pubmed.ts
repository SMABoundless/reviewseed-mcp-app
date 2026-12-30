import { DOMParser } from "@xmldom/xmldom";
import { buildUnmatched, cleanDoi, withUnmatched, type LookupResult } from "./lookup.js";
import { authorField } from "./author-names.js";
import { createLimiter, paceMs } from "./rate-limit.js";
import type { AdvField, Article, SearchResult } from "./types.js";
import { fetchUpstream, Questions, unreadable, UpstreamTimeoutError, type Reply } from "./upstream.js";

const PUBMED_BASE = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils";
// NCBI E-utilities policy requires `tool` and `email` so abusive traffic can
// be traced back to a maintainer instead of the IP getting cold-blocked.
// An optional NCBI_API_KEY lifts the cap from 3 to 10 req/sec. Server-side
// only — the website can't do this, since a key shipped to a browser is public.
// Unset, behavior is exactly as before.
const NCBI_API_KEY = process.env.NCBI_API_KEY?.trim() || "";
const NCBI_TOOL_PARAMS = `tool=ReviewSeedMCP&email=${encodeURIComponent("smadams@northwestern.edu")}` +
  (NCBI_API_KEY ? `&api_key=${encodeURIComponent(NCBI_API_KEY)}` : "");
// ~9/sec with a key: the same small margin under NCBI's cap as the unkeyed pace.
const limit = createLimiter(paceMs(NCBI_API_KEY ? 110 : 350));

// NCBI's unauthenticated cap is 3 req/sec; our limiter paces starts at ~2.85/sec
// with zero margin, so an occasional 429 is expected under sustained use (e.g.
// several rapid tool calls in one session), not a sign anything is broken.
// One retry with a short backoff clears the vast majority of these — verified
// live: a solo sequential run still hit one 429 in 10 calls with no retry.
// Exported for the PubMed Central adapter, which talks to the same service
// under the same cap: one limiter for both, or the two together would exceed it.
export async function ncbiFetch(url: string, attempt = 0): Promise<Reply> {
  await limit();
  const sep = url.includes("?") ? "&" : "?";
  let r: Reply;
  try {
    r = await fetchUpstream("NCBI", url + sep + NCBI_TOOL_PARAMS);
  } catch (err) {
    // A dropped connection or DNS blip presents as a thrown fetch with no
    // status, so the 429 branch below can't see it. Kept in step with the
    // website, where this matters more sharply: a rate-limited NCBI response
    // carries no CORS headers, so the browser rejects the fetch outright and
    // the status is unreadable. Same one-retry policy either way,
    // except after a full time limit: a second would double an already long wait.
    if (attempt < 1 && !(err instanceof UpstreamTimeoutError)) {
      await new Promise(res => setTimeout(res, 600));
      return ncbiFetch(url, attempt + 1);
    }
    throw err;
  }
  if (r.status === 429 && attempt < 1) {
    await new Promise(res => setTimeout(res, 600));
    return ncbiFetch(url, attempt + 1);
  }
  return r;
}

const stripTags = (s: string) => (s || "").replace(/<[^>]+>/g, "");

export const NCBI_BASE = PUBMED_BASE;

export async function esearch(term: string, retstart = 0, retmax = 10, db: "pubmed" | "pmc" = "pubmed"): Promise<{ ids: string[]; total: number; error?: string }> {
  const params = `db=${db}&retmode=json&retmax=${retmax}&retstart=${retstart}&term=${encodeURIComponent(term)}&sort=relevance`;
  const r = await ncbiFetch(`${PUBMED_BASE}/esearch.fcgi?${params}`);
  if (!r.ok) throw new Error(`esearch HTTP ${r.status}`);
  // NCBI sometimes returns a 200 with an ERROR string containing a literal
  // newline (e.g. during backend outages) — that breaks JSON.parse, so parse
  // manually and regex-extract the message on failure.
  const text = await r.text();
  try {
    const j = JSON.parse(text) as { esearchresult?: { idlist?: string[]; count?: string; ERROR?: string } };
    if (j.esearchresult?.ERROR) return { ids: [], total: 0, error: j.esearchresult.ERROR };
    return { ids: j.esearchresult?.idlist ?? [], total: parseInt(j.esearchresult?.count ?? "0", 10) };
  } catch {
    const m = text.match(/"ERROR"\s*:\s*"([^"\n\r]+)/);
    return { ids: [], total: 0, error: m ? m[1].replace(/\\$/, "").trim() : "malformed response from NCBI" };
  }
}

// PubMed serves two kinds of record in one PubmedArticleSet: journal articles
// (PubmedArticle) and books and book chapters from the NCBI Bookshelf
// (PubmedBookArticle: StatPearls, GeneReviews, agency reports). Reading only
// the first dropped every book without a word, so a page asked for 25 records
// could show 24 while the total still counted all of them.
const RECORD_TAGS = ["PubmedArticle", "PubmedBookArticle"] as const;

export async function efetchXml(pmids: string[]): Promise<Record<string, Article>> {
  if (!pmids.length) return {};
  const r = await ncbiFetch(`${PUBMED_BASE}/efetch.fcgi?db=pubmed&id=${pmids.join(",")}&rettype=xml&retmode=xml`);
  // Unlike esearch (JSON, checked below), this was never checking r.ok before
  // parsing — a 429/5xx response (empty or non-XML body) fed straight into
  // DOMParser produced a cryptic "missing root element" instead of a clear
  // error. Confirmed live: this is what a transient NCBI rate-limit blip
  // looked like before this fix.
  if (!r.ok) throw new Error(`efetch HTTP ${r.status}`);
  const xml = await r.text();
  // Records NCBI does not have come back as an empty set. Anything else (a
  // maintenance page served with a 200) is no answer, not an empty one.
  if (!xml.includes("<PubmedArticleSet")) throw unreadable("NCBI");
  const doc = new DOMParser().parseFromString(xml, "text/xml");
  const out: Record<string, Article> = {};
  const records = RECORD_TAGS.flatMap(tag => {
    const els = doc.getElementsByTagName(tag);
    return Array.from({ length: els.length }, (_, i) => ({ art: els[i], isBook: tag === "PubmedBookArticle" }));
  });
  for (const { art, isBook } of records) {
    const first = (name: string) => art.getElementsByTagName(name)[0];
    const pmid = first("PMID")?.textContent?.trim();
    if (!pmid) continue;
    // A chapter has its own ArticleTitle and names its book in BookTitle; a
    // whole book has only BookTitle. Where a journal would be named, a chapter
    // gives its book and a whole book its publisher, as PubMed's own citation
    // does ("In: StatPearls", "Washington (DC): PCORI").
    const articleTitle = stripTags(first("ArticleTitle")?.textContent ?? "").trim();
    const bookTitle = isBook ? stripTags(first("BookTitle")?.textContent ?? "").trim() : "";
    const isChapter = isBook && !!articleTitle;
    const title = articleTitle || bookTitle;
    // A journal article gives the journal's full title, as the website does,
    // and falls back to the abbreviation when a record has no title.
    const journal = !isBook ? (first("Journal")?.getElementsByTagName("Title")[0]?.textContent?.trim() || first("ISOAbbreviation")?.textContent?.trim() || "")
      : isChapter ? bookTitle
      : first("PublisherName")?.textContent?.trim() ?? "";
    // A chapter is dated by when it was contributed: the book's own PubDate can
    // be decades older (GeneReviews has carried 1993 since it began).
    const year = (isChapter ? first("ContributionDate")?.getElementsByTagName("Year")[0]?.textContent : undefined)
      ?? first("PubDate")?.getElementsByTagName("Year")[0]?.textContent
      ?? first("MedlineDate")?.textContent?.slice(0, 4) ?? "";
    // A book record can carry several AuthorLists: the book's editors, the
    // book's authors, and a chapter's own authors (a direct child of
    // BookDocument, where the book's lists sit inside Book). Reading every
    // Author in document order, as for an article, would credit a GeneReviews
    // chapter to the series editors. Take the chapter's own authors, else the
    // book's authors, else whichever list comes first.
    let authorEls = art.getElementsByTagName("Author");
    if (isBook) {
      const lists = art.getElementsByTagName("AuthorList");
      const pick = (own: boolean, type?: string) => {
        for (let j = 0; j < lists.length; j++) {
          if (own && lists[j].parentNode?.nodeName !== "BookDocument") continue;
          if (type && lists[j].getAttribute("Type") !== type) continue;
          return lists[j];
        }
        return undefined;
      };
      const list = (isChapter ? pick(true, "authors") ?? pick(true) : undefined) ?? pick(false, "authors") ?? pick(false);
      if (list) authorEls = list.getElementsByTagName("Author");
    }
    const authors: string[] = [];
    for (let j = 0; j < authorEls.length; j++) {
      const last = authorEls[j].getElementsByTagName("LastName")[0]?.textContent ?? "";
      const init = authorEls[j].getElementsByTagName("Initials")[0]?.textContent ?? "";
      const group = authorEls[j].getElementsByTagName("CollectiveName")[0]?.textContent ?? "";
      const name = [last, init].filter(Boolean).join(" ") || stripTags(group).replace(/\s+/g, " ").trim();
      if (name) authors.push(name);
    }
    const mesh: string[] = [];
    const descriptors = art.getElementsByTagName("DescriptorName");
    for (let j = 0; j < descriptors.length; j++) {
      const t = descriptors[j].textContent?.trim();
      if (t) mesh.push(t);
    }
    const keywords: string[] = [];
    const kwEls = art.getElementsByTagName("Keyword");
    for (let j = 0; j < kwEls.length; j++) {
      const t = kwEls[j].textContent?.trim();
      if (t && t.length > 1) keywords.push(t);
    }
    const idEls = art.getElementsByTagName("ArticleId");
    let doi = "";
    for (let j = 0; j < idEls.length; j++) {
      if (idEls[j].getAttribute("IdType") === "doi") { doi = idEls[j].textContent?.trim() ?? ""; break; }
    }
    const abstractEls = art.getElementsByTagName("AbstractText");
    let abstractText = "";
    for (let j = 0; j < abstractEls.length; j++) abstractText += (abstractEls[j].textContent ?? "") + " ";
    const pubtypes: string[] = [];
    const ptEls = art.getElementsByTagName("PublicationType");
    for (let j = 0; j < ptEls.length; j++) { const t = ptEls[j].textContent?.trim(); if (t) pubtypes.push(t); }

    out[pmid] = {
      src: "pubmed", pmid, doi, title: title || "Untitled",
      authors, year: (year ?? "").match(/\d{4}/)?.[0] ?? "", journal,
      keywords: [...new Set(keywords)], mesh: [...new Set(mesh)], eric: [],
      abstract: stripTags(abstractText).trim(), pubtypes,
      url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
      ...(isBook ? { kind: isChapter ? "chapter" as const : "book" as const } : {}),
    };
  }
  return out;
}

export async function pubmedSearch(term: string, page: number, pageSize: number): Promise<SearchResult> {
  const retstart = (page - 1) * pageSize;
  const r = await esearch(term, retstart, pageSize);
  if (r.error) return { articles: [], total: 0, error: r.error };
  if (!r.ids.length) return { articles: [], total: r.total };
  const details = await efetchXml(r.ids);
  return { articles: r.ids.map(id => details[id]).filter(Boolean), total: r.total };
}

export async function pubmedFetchByIds(ids: string[]): Promise<Article[]> {
  const details = await efetchXml(ids);
  return ids.map(id => details[id]).filter(Boolean);
}

export async function pubmedEsearchIds(term: string, retmax: number, retstart = 0): Promise<string[]> {
  const r = await esearch(term, retstart, retmax);
  if (r.error) throw new Error(r.error);
  return r.ids;
}

// PMIDs are exact; DOIs resolve via esearch's [doi] field; titles are
// best-effort fallback via [Title].
//
// Anything pasted that produced no record is reported in `unmatched` (see
// lookup.ts): an identifier PubMed has no record for, or an entry with no
// identifier and no title match. One PubMed did not answer for is reported as
// not checked, never as having no record.
const PMID_TAGGED = /(?:PMID|pmid)[:\s]*(\d{7,8})/g;
const PMID_BARE_LINE = /^\s*(\d{7,8})\s*$/gm;
const DOI = /10\.\d{4,}\/\S+/g;

export async function pubmedLookup(text: string): Promise<LookupResult> {
  const requested: string[] = [];
  const found = new Set<string>();
  const addPmid = (id: string) => { if (!found.has(id)) { found.add(id); requested.push(id); } };
  for (const m of text.matchAll(PMID_TAGGED)) addPmid(m[1]);
  for (const m of text.matchAll(PMID_BARE_LINE)) addPmid(m[1]);

  const pubmed = new Questions();
  const doiToPmid = new Map<string, string | null>();
  for (const m of text.matchAll(DOI)) {
    const doi = cleanDoi(m[0]);
    if (doiToPmid.has(doi)) continue;
    const ids = await pubmed.ask([doi], () => pubmedEsearchIds(`${doi}[doi]`, 1)) ?? [];
    doiToPmid.set(doi, ids[0] ?? null);
    requested.push(doi);
    if (ids[0]) found.add(ids[0]);
  }

  const titleTried = new Set<string>();
  const titleMatched = new Set<string>();
  if (!found.size) {
    const lines = text.split(/\n+/).filter(l => l.trim().length > 40);
    for (const line of lines.slice(0, 10)) {
      const t = line.replace(/^\d+\.\s*/, "").split(/[.;]\s+\d{4}/)[0].trim().slice(0, 120);
      if (t.length < 15) continue;
      titleTried.add(line.trim());
      const ids = await pubmed.ask([line.trim()], () => pubmedEsearchIds(`${t}[Title]`, 1)) ?? [];
      if (ids[0]) { found.add(ids[0]); titleMatched.add(line.trim()); }
    }
  }

  const articles = found.size ? await pubmedFetchByIds([...found]) : [];
  const have = new Set(articles.map(a => a.pmid));
  const resolved = new Set<string>();
  for (const id of requested) {
    const pmid = doiToPmid.has(id) ? doiToPmid.get(id) : id;
    if (pmid && have.has(pmid)) resolved.add(id);
  }
  const report = buildUnmatched({
    text, sourceLabel: "PubMed", accepts: "PMID or DOI",
    idPatterns: [PMID_TAGGED, PMID_BARE_LINE, DOI],
    requested, resolved, titleTried, titleMatched, unchecked: pubmed.unanswered,
  });
  return withUnmatched(articles.length ? { articles } : { articles: [], error: pubmed.failure ?? "No articles found" }, report);
}

export async function pubmedAuthorSearch(name: string, page: number, pageSize: number): Promise<SearchResult> {
  return pubmedSearch(`"${name}"[${authorField(name)}]`, page, pageSize);
}

// Mirrors pubmed.ncbi.nlm.nih.gov/advanced/ — same options, same labels,
// same alphabetical order. Tags are E-utilities' short bracket-tag forms.
export const PUBMED_FIELDS: AdvField[] = [
  { label: "Affiliation", tag: "ad" },
  { label: "All Fields", tag: "all" },
  { label: "Author", tag: "au" },
  { label: "Author - Corporate", tag: "cn" },
  { label: "Author - First", tag: "1au" },
  { label: "Author - Identifier", tag: "auid" },
  { label: "Author - Last", tag: "lastau" },
  { label: "Book", tag: "book" },
  { label: "Conflict of Interest Statements", tag: "cois" },
  { label: "Date - Completion", tag: "dcom" },
  { label: "Date - Create", tag: "crdt" },
  { label: "Date - Entry", tag: "edat" },
  { label: "Date - MeSH", tag: "mhda" },
  { label: "Date - Modification", tag: "lr" },
  { label: "Date - Publication", tag: "dp" },
  { label: "EC/RN Number", tag: "rn" },
  { label: "Editor", tag: "ed" },
  { label: "Filter", tag: "filter" },
  { label: "Grants and Funding", tag: "gr" },
  { label: "ISBN", tag: "isbn" },
  { label: "Investigator", tag: "ir" },
  { label: "Issue", tag: "ip" },
  { label: "Journal", tag: "ta" },
  { label: "Language", tag: "la" },
  { label: "Location ID", tag: "lid" },
  { label: "MeSH Major Topic", tag: "majr" },
  { label: "MeSH Subheading", tag: "sh" },
  { label: "MeSH Terms", tag: "mh" },
  { label: "Other Term", tag: "ot" },
  { label: "Pagination", tag: "pg" },
  { label: "Pharmacological Action", tag: "pa" },
  { label: "Publication Type", tag: "pt" },
  { label: "Publisher", tag: "pubn" },
  { label: "Secondary Source ID", tag: "si" },
  { label: "Subject - Personal Name", tag: "ps" },
  { label: "Supplementary Concept", tag: "nm" },
  { label: "Text Word", tag: "tw" },
  { label: "Title", tag: "ti" },
  { label: "Title/Abstract", tag: "tiab" },
  { label: "Transliterated Title", tag: "tt" },
  { label: "Volume", tag: "vi" },
];

export const pubmedAssembleTerm = (field: string, value: string): string => {
  const t = value.trim();
  return field === "all" ? `"${t}"` : `"${t}"[${field}]`;
};
