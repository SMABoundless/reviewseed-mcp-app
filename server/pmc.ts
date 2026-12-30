// PubMed Central (PMC): the fourth source, and the only one that searches
// full text. It is reached through the same NCBI E-utilities as PubMed
// (db=pmc), so it shares PubMed's limiter, retry and optional API key.
//
// WHAT A PMC RECORD IS HERE. Its key (`pmid`, the generic record key) is the
// PMCID, "PMC13875383". About ten in eleven PMC records are also in PubMed,
// and those carry the PMID in `pubmedId`. For them the abstract, MeSH
// headings, author keywords and publication types are read from the PubMed
// record with the existing PubMed reader: PMC's own XML has no MeSH at all.
// A record PMC holds on its own (a conference abstract, a journal PubMed does
// not index) is read from PMC's XML: abstract and author keywords, no headings.
//
// Full text is searched, never downloaded or shown. PMC's rules name
// E-utilities as an approved route for automated use; article licences vary,
// and nothing here redistributes an article.
//
// Three requests for a page of results where PubMed takes two: the search,
// the summaries (which say which records have a PMID), then the PubMed
// records. A fourth only when the page holds a record with no PMID.
import { DOMParser } from "@xmldom/xmldom";
import { authorField } from "./author-names.js";
import { buildUnmatched, cleanDoi, withUnmatched, type LookupResult } from "./lookup.js";
import { efetchXml, esearch, NCBI_BASE, ncbiFetch } from "./pubmed.js";
import type { Article, SearchResult } from "./types.js";
import { Questions } from "./upstream.js";

export { PMC_COVERAGE_NOTE, PMC_FIELDS, pmcAssembleTerm, pmcKwTerm, pmcSearchUrl } from "./pmc-syntax.js";

const stripTags = (s: string) => (s || "").replace(/<[^>]+>/g, "");
const squeeze = (s: string) => s.replace(/\s+/g, " ").trim();

/** "PMC13875383" from a PMCID in any case, or from the bare number E-utilities uses. */
export const toPmcid = (id: string): string => `PMC${String(id).trim().replace(/^pmc/i, "")}`;
export const pmcArticleUrl = (pmcid: string): string => `https://pmc.ncbi.nlm.nih.gov/articles/${pmcid}/`;

/** What a PMC document summary gives: enough to list a record and to find its PubMed twin. */
export interface PmcSummary {
  pmcid: string;
  pubmedId: string;
  doi: string;
  title: string;
  authors: string[];
  journal: string;
  year: string;
}

// SHARED LOGIC from here to pmcRecords (twins: index.html's page-globals
// parsePmcSummaries / parsePmcJats / pmcRecords). Both run the canned payloads
// in tests/fixtures/parser-inputs.json and must produce parser-expected.json.

/**
 * Read an esummary (db=pmc, JSON) reply. A number PMC has no record for comes
 * back as `{ uid, error }` and is left out.
 */
export function parsePmcSummaries(json: any): Record<string, PmcSummary> {
  const out: Record<string, PmcSummary> = {};
  const result = json?.result ?? {};
  for (const uid of (result.uids ?? []) as string[]) {
    const d = result[uid];
    if (!d || d.error) continue;
    const idOf = (type: string): string =>
      String((d.articleids ?? []).find((a: any) => a.idtype === type)?.value ?? "").trim();
    const pmid = idOf("pmid");
    out[uid] = {
      pmcid: toPmcid(idOf("pmcid") || uid),
      // esummary writes "0" for a record with no PubMed twin in some replies
      pubmedId: /^[1-9]\d*$/.test(pmid) ? pmid : "",
      doi: idOf("doi"),
      title: squeeze(stripTags(String(d.title ?? ""))),
      authors: ((d.authors ?? []) as any[]).map(a => String(a?.name ?? "").trim()).filter(Boolean),
      journal: String(d.fulljournalname || d.source || "").trim(),
      year: String(d.pubdate || d.epubdate || d.printpubdate || "").match(/\d{4}/)?.[0] ?? "",
    };
  }
  return out;
}

/**
 * Abstract and author keywords from PMC's own XML (JATS), by PMCID. Only the
 * front matter is read: an open article's reply also carries its whole body.
 *
 * The abstract is the first one that is not a special kind (a graphical or
 * plain-language abstract carries `abstract-type`); a translated abstract is
 * a different element and is not read. Its paragraphs are joined, and section
 * titles ("Background") are left out, as the PubMed reader leaves out labels.
 */
export function parsePmcJats(xml: string): Record<string, { abstract: string; keywords: string[] }> {
  const out: Record<string, { abstract: string; keywords: string[] }> = {};
  if (!xml.trim()) return out;
  const doc = new DOMParser().parseFromString(xml, "text/xml");
  const articles = doc.getElementsByTagName("article");
  for (let i = 0; i < articles.length; i++) {
    const front = articles[i].getElementsByTagName("front")[0];
    if (!front) continue;
    let pmcid = "";
    const ids = front.getElementsByTagName("article-id");
    for (let j = 0; j < ids.length && !pmcid; j++) {
      const type = ids[j].getAttribute("pub-id-type");
      const v = ids[j].textContent?.trim() ?? "";
      // "pmcid" holds PMC123; older replies used "pmc" with the bare number
      if ((type === "pmcid" || type === "pmc") && /^(pmc)?\d+$/i.test(v)) pmcid = toPmcid(v);
    }
    if (!pmcid) continue;

    const abstracts = front.getElementsByTagName("abstract");
    let chosen = abstracts[0];
    for (let j = 0; j < abstracts.length; j++) {
      if (!abstracts[j].getAttribute("abstract-type")) { chosen = abstracts[j]; break; }
    }
    let abstract = "";
    if (chosen) {
      const paras = chosen.getElementsByTagName("p");
      const parts: string[] = [];
      for (let j = 0; j < paras.length; j++) parts.push(squeeze(paras[j].textContent ?? ""));
      abstract = paras.length ? parts.filter(Boolean).join(" ") : squeeze(chosen.textContent ?? "");
    }

    const keywords: string[] = [];
    const kwds = front.getElementsByTagName("kwd");
    for (let j = 0; j < kwds.length; j++) {
      const t = squeeze(kwds[j].textContent ?? "");
      if (t.length > 1) keywords.push(t);
    }
    out[pmcid] = { abstract, keywords: [...new Set(keywords)] };
  }
  return out;
}

/**
 * The records for a page of PMC numbers, in the order given. A record with a
 * PubMed twin is that PubMed record under its PMC identity; one without is
 * built from the summary and PMC's XML.
 */
export function pmcRecords(
  uids: string[],
  summaries: Record<string, PmcSummary>,
  pubmed: Record<string, Article>,
  jats: Record<string, { abstract: string; keywords: string[] }>,
): Article[] {
  const out: Article[] = [];
  for (const uid of uids) {
    const s = summaries[uid];
    if (!s) continue;
    const twin = s.pubmedId ? pubmed[s.pubmedId] : undefined;
    const own = jats[s.pmcid];
    out.push({
      src: "pmc",
      pmid: s.pmcid,
      doi: twin?.doi || s.doi,
      title: twin?.title || s.title || "Untitled",
      authors: twin?.authors?.length ? twin.authors : s.authors,
      year: twin?.year || s.year,
      journal: twin?.journal || s.journal,
      keywords: twin ? twin.keywords : own?.keywords ?? [],
      mesh: twin ? twin.mesh : [],
      eric: [],
      abstract: twin ? twin.abstract : own?.abstract ?? "",
      pubtypes: twin ? twin.pubtypes : [],
      url: pmcArticleUrl(s.pmcid),
      ...(twin?.kind ? { kind: twin.kind } : {}),
      ...(s.pubmedId ? { pubmedId: s.pubmedId } : {}),
    });
  }
  return out;
}

// ── Fetching ─────────────────────────────────────────────────────────────────

/** The document summaries for PMC numbers (the digits of a PMCID), keyed by number. */
export async function pmcSummaries(uids: string[]): Promise<Record<string, PmcSummary>> {
  if (!uids.length) return {};
  const r = await ncbiFetch(`${NCBI_BASE}/esummary.fcgi?db=pmc&retmode=json&id=${uids.join(",")}`);
  if (!r.ok) throw new Error(`esummary HTTP ${r.status}`);
  const text = await r.text();
  try {
    return parsePmcSummaries(JSON.parse(text));
  } catch {
    throw new Error("malformed summary response from NCBI");
  }
}

// An open article's XML carries its whole body, about 120 KB, so a large page
// of records with no PubMed twin (an export of what full text adds can ask for
// 200) is read in parts rather than as one reply of many megabytes.
const JATS_BATCH = 20;

async function efetchJats(uids: string[]): Promise<Record<string, { abstract: string; keywords: string[] }>> {
  const out: Record<string, { abstract: string; keywords: string[] }> = {};
  for (let i = 0; i < uids.length; i += JATS_BATCH) {
    // A part that fails leaves only its own records without an abstract
    try {
      const r = await ncbiFetch(`${NCBI_BASE}/efetch.fcgi?db=pmc&id=${uids.slice(i, i + JATS_BATCH).join(",")}`);
      if (r.ok) Object.assign(out, parsePmcJats(await r.text()));
    } catch { /* listed from the summary alone */ }
  }
  return out;
}

/**
 * One article's XML, as NCBI gives it out: the whole text when its publisher
 * allows that, otherwise its front matter and a comment saying the text is
 * withheld. Fetched only when a reader asks where a keyword matched; never in
 * bulk.
 */
export async function pmcArticleXml(pmcid: string): Promise<string> {
  const uid = toPmcid(pmcid).slice(3);
  const r = await ncbiFetch(`${NCBI_BASE}/efetch.fcgi?db=pmc&id=${uid}`);
  if (!r.ok) throw new Error(`efetch HTTP ${r.status}`);
  return r.text();
}

/** Full records for PMC numbers (the digits of a PMCID), in the order given. */
export async function pmcFetchByUids(uids: string[]): Promise<Article[]> {
  if (!uids.length) return [];
  const summaries = await pmcSummaries(uids);
  const pmids = [...new Set(Object.values(summaries).map(s => s.pubmedId).filter(Boolean))];
  const pubmed = await efetchXml(pmids);
  // PMC's own XML is read for records with no PubMed twin, and for one whose
  // twin PubMed did not return, so that neither is listed without an abstract.
  const alone = uids.filter(u => summaries[u] && !pubmed[summaries[u].pubmedId]);
  // Its abstract and keywords are extras: a failure there must not cost the
  // page its records, so such a record is listed from its summary alone.
  return pmcRecords(uids, summaries, pubmed, await efetchJats(alone));
}

export async function pmcSearch(term: string, page: number, pageSize: number): Promise<SearchResult> {
  const r = await esearch(term, (page - 1) * pageSize, pageSize, "pmc");
  if (r.error) return { articles: [], total: 0, error: r.error };
  if (!r.ids.length) return { articles: [], total: r.total };
  return { articles: await pmcFetchByUids(r.ids), total: r.total };
}

export async function pmcAuthorSearch(name: string, page: number, pageSize: number): Promise<SearchResult> {
  return pmcSearch(`"${name}"[${authorField(name)}]`, page, pageSize);
}

// PMCIDs are exact. A PMID or a DOI is looked up in PMC, so one whose article
// PMC does not hold is reported as not found, which is the useful answer:
// the article exists, but not here. Titles are a best-effort fallback.
const PMCID = /\bPMC\s?(\d{4,9})\b/gi;
const PMID_TAGGED = /(?:PMID|pmid)[:\s]*(\d{7,8})/g;
const PMID_BARE_LINE = /^\s*(\d{7,8})\s*$/gm;
const DOI = /10\.\d{4,}\/\S+/g;
// Identifiers are OR'd into one search, in batches that keep the address short
const LOOKUP_BATCH = 40;

export async function pmcLookup(text: string): Promise<LookupResult> {
  const requested: string[] = [];
  const seen = new Set<string>();
  const ask = (id: string) => { if (!seen.has(id)) { seen.add(id); requested.push(id); } };
  const pmcids: string[] = [], pmids: string[] = [], dois: string[] = [];
  for (const m of text.matchAll(PMCID)) { const id = `PMC${m[1]}`; if (!seen.has(id)) pmcids.push(id); ask(id); }
  for (const re of [PMID_TAGGED, PMID_BARE_LINE]) {
    for (const m of text.matchAll(re)) { if (!seen.has(m[1])) pmids.push(m[1]); ask(m[1]); }
  }
  for (const m of text.matchAll(DOI)) { const d = cleanDoi(m[0]); if (!seen.has(d)) dois.push(d); ask(d); }

  const uids = new Set<string>(pmcids.map(id => id.slice(3)));
  const pmc = new Questions();
  const numbers = async (term: string, max: number): Promise<string[]> => {
    const r = await esearch(term, 0, max, "pmc");
    if (r.error) throw new Error(r.error);
    return r.ids;
  };
  const find = async (ids: string[], clause: (id: string) => string) => {
    for (let i = 0; i < ids.length; i += LOOKUP_BATCH) {
      const batch = ids.slice(i, i + LOOKUP_BATCH);
      const got = await pmc.ask(batch, () => numbers(batch.map(clause).join(" OR "), batch.length * 2));
      got?.forEach(id => uids.add(id));
    }
  };
  await find(pmids, id => `${id}[pmid]`);
  // [doi] is not a PMC field (it would search All Fields); [pid] is
  await find(dois, d => `"${d.replace(/"/g, "")}"[pid]`);

  const titleTried = new Set<string>();
  const titleMatched = new Set<string>();
  if (!uids.size) {
    const lines = text.split(/\n+/).filter(l => l.trim().length > 40);
    for (const line of lines.slice(0, 10)) {
      const t = line.replace(/^\d+\.\s*/, "").split(/[.;]\s+\d{4}/)[0].trim().slice(0, 120).replace(/"/g, "");
      if (t.length < 15) continue;
      titleTried.add(line.trim());
      const [uid] = await pmc.ask([line.trim()], () => numbers(`"${t}"[ti]`, 1)) ?? [];
      if (uid) { uids.add(uid); titleMatched.add(line.trim()); }
    }
  }

  const articles = uids.size ? await pmcFetchByUids([...uids]) : [];
  const have = new Set<string>();
  for (const a of articles) {
    have.add(a.pmid);
    if (a.pubmedId) have.add(a.pubmedId);
    if (a.doi) have.add(a.doi.toLowerCase());
  }
  const resolved = new Set(requested.filter(id => have.has(id) || have.has(id.toLowerCase())));
  const report = buildUnmatched({
    text, sourceLabel: "PubMed Central", accepts: "PMCID, PMID or DOI",
    idPatterns: [PMCID, PMID_TAGGED, PMID_BARE_LINE, DOI],
    requested, resolved, titleTried, titleMatched, unchecked: pmc.unanswered,
  });
  return withUnmatched(articles.length ? { articles } : { articles: [], error: pmc.failure ?? "No articles found" }, report);
}
