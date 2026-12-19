// What full text adds, the network half: runs the PubMed Central and PubMed
// versions of a search and matches their records, without moving record
// numbers through this server. NCBI's history server keeps each result set,
// and its link service carries a set across between the two databases, so a
// comparison costs five to eight requests however many records it involves.
//
// The website does the same from the browser (index.html's compareFullText),
// so the two must take the same route. Checked live on 2026-12-19:
//   semaglutide and gallstones  PMC 265, PubMed 41: 28 shared, 237 added
//                                (235 with a PubMed record, 2 without)
//   EPDS in full text            PubMed 11,884, over the limit: 4,453 shared,
//                                5,588 added, in 12 requests
//   either direction of linking gives the same split.
//
// The link service's limit is the one thing that shapes the route. It carries
// at most FULL_TEXT_LINK_LIMIT records, and above that it fails quietly or
// returns a short set, so every set is counted before it is linked:
//   1. PubMed search within the limit: link its records into PubMed Central.
//      Added = PMC records not among them.
//   2. Otherwise, PMC records that have a PubMed record within the limit: link
//      them into PubMed, keep the ones the PubMed search also finds, and link
//      those back. Added = PMC records not among them.
//   3. Otherwise the search is too broad to match, and only the PMC records
//      with no PubMed record at all are known to be added.
// Then the added records PMC has not linked to PubMed yet are checked by PMID
// (checkNotYetLinked, below).
import { FULL_TEXT_LINK_LIMIT } from "./full-text.js";
import { pmcFetchByUids, pmcSummaries } from "./pmc.js";
import { NCBI_BASE, ncbiFetch } from "./pubmed.js";
import type { Article } from "./types.js";

type Db = "pubmed" | "pmc";

/** A result set NCBI holds: query key `key` within the session `webEnv`. */
export interface HistorySet { webEnv: string; key: string }

/** Raised when NCBI no longer holds a result set (it keeps them for a limited time). */
export class HistoryExpired extends Error {
  constructor() { super("NCBI no longer holds this comparison. Run it again."); this.name = "HistoryExpired"; }
}

const LINK_FAILED = "NCBI's link service did not answer, so the two databases' records could not be matched. Try again in a moment.";
// PMC records that carry a PMID, read from the record itself. Current: a new
// record has its PMID at once.
const HAS_PMID = "1:99999999[pmid]";
// PMC records NCBI has linked to their PubMed record. This lags: the newest
// records carry a PMID for a while before they are linked (2026-12-19: 8 of
// 3,202 photovoice records, 213 of 16,103 semaglutide ones). The link
// service lags the same way, so such a record cannot be matched through it.
const LINKED = "pmc pubmed[sb]";
/** The most not-yet-linked added records checked against the PubMed search one by one */
export const UNLINKED_CHECK_MAX = 200;

interface Found extends HistorySet { count: number; ids: string[] }

async function historySearch(db: Db, term: string, webEnv?: string, retstart = 0, retmax = 0): Promise<Found> {
  const params = new URLSearchParams({ db, term, usehistory: "y", retmode: "json", retstart: String(retstart), retmax: String(retmax), sort: "relevance" });
  if (webEnv) params.set("WebEnv", webEnv);
  const r = await ncbiFetch(`${NCBI_BASE}/esearch.fcgi?${params}`);
  if (!r.ok) throw new Error(`esearch HTTP ${r.status}`);
  const text = await r.text();
  let j: any;
  try { j = JSON.parse(text)?.esearchresult; } catch { /* below */ }
  if (!j) throw new Error("malformed response from NCBI");
  if (j.ERROR) throw new Error(String(j.ERROR));
  // A set NCBI no longer holds is not an error to it: it answers with no
  // records, query key -1 and "Wrong subquery". Read as a count, that would
  // say full text adds nothing, so it is raised instead.
  const messages: string[] = j.warninglist?.outputmessages ?? [];
  if (String(j.querykey) === "-1" || messages.some(m => /^Wrong subquery/i.test(m))) throw new HistoryExpired();
  return { count: parseInt(j.count ?? "0", 10) || 0, key: String(j.querykey), webEnv: String(j.webenv ?? webEnv ?? ""), ids: j.idlist ?? [] };
}

/**
 * The records of set `key` carried from one database into the other, as a new
 * set in the same session. null when none of them has a counterpart. The
 * caller must have counted the set: above FULL_TEXT_LINK_LIMIT the answer is
 * not to be trusted.
 */
async function historyLink(from: Db, to: Db, key: string, webEnv: string): Promise<string | null> {
  const linkname = `${from}_${to}`;
  const params = new URLSearchParams({ dbfrom: from, db: to, linkname, query_key: key, WebEnv: webEnv, cmd: "neighbor_history", retmode: "json" });
  const r = await ncbiFetch(`${NCBI_BASE}/elink.fcgi?${params}`);
  if (!r.ok) throw new Error(`elink HTTP ${r.status}`);
  let j: any;
  try { j = JSON.parse(await r.text()); } catch { throw new Error(LINK_FAILED); }
  // A failure is an empty reply; "no counterparts" is a link set with no history
  const set = j?.linksets?.[0];
  if (!set) throw new Error(LINK_FAILED);
  const histories: any[] = set.linksetdbhistories ?? [];
  const h = histories.find(x => x?.linkname === linkname) ?? histories[0];
  return h?.querykey ? String(h.querykey) : null;
}

export interface FullTextComparison {
  pmcTotal: number;
  pubmedTotal: number;
  overlap: number | null;
  added: number | null;
  addedInPubmed: number | null;
  notInPubmed: number;
  /** Added records NCBI has not yet linked to their PubMed record, too many to check one by one */
  unlinked: number;
  /** What the record list holds: the added records, or only those not in PubMed when too broad to match */
  listed: "added" | "not-in-pubmed";
  /** The listed set, held by NCBI, to page through; null when it is empty */
  history: HistorySet | null;
  searchesRun: number;
}

/**
 * Run both searches and match their records. The limits are NCBI's and this
 * file's; a test passes smaller ones to reach the routes for large sets
 * without building ten thousand records.
 */
export async function compareFullText(
  pubmedQuery: string,
  pmcQuery: string,
  { linkLimit = FULL_TEXT_LINK_LIMIT, unlinkedCheckMax = UNLINKED_CHECK_MAX }: { linkLimit?: number; unlinkedCheckMax?: number } = {},
): Promise<FullTextComparison> {
  let searches = 0;
  const search = (db: Db, term: string, webEnv?: string, retmax = 0) => { searches++; return historySearch(db, term, webEnv, 0, retmax); };
  const link = (from: Db, to: Db, key: string, webEnv: string) => { searches++; return historyLink(from, to, key, webEnv); };

  const pmc = await search("pmc", pmcQuery);
  const W = pmc.webEnv;
  const pubmed = await search("pubmed", pubmedQuery, W);
  // Of a set of PMC records, those PubMed does not hold
  const alone = (of: Found) => search("pmc", `#${of.key} NOT ${HAS_PMID}`, W);
  const result = (listed: FullTextComparison["listed"], shown: Found | null, added: number | null, notInPubmed: number, unlinked = 0): FullTextComparison => ({
    pmcTotal: pmc.count,
    pubmedTotal: pubmed.count,
    overlap: added === null ? null : pmc.count - added,
    added,
    addedInPubmed: added === null ? null : Math.max(0, added - notInPubmed),
    notInPubmed,
    unlinked,
    listed,
    history: shown && shown.count > 0 ? { webEnv: shown.webEnv || W, key: shown.key } : null,
    searchesRun: searches,
  });
  const finish = async (added: Found, checkUnlinked: boolean): Promise<FullTextComparison> => {
    if (added.count === 0) return result("added", null, 0, 0);
    let unlinked = 0;
    if (checkUnlinked) ({ added, unlinked } = await checkNotYetLinked(added));
    return result("added", added, added.count, added.count ? (await alone(added)).count : 0, unlinked);
  };

  // A record PMC has linked to PubMed is matched through the links. One it
  // has not linked yet, though it carries a PMID, cannot be, so it would be
  // counted as added even when the PubMed search finds it. Those are read by
  // PMID and checked against the PubMed search directly, and the ones it
  // finds are taken out of the added set.
  const checkNotYetLinked = async (added: Found): Promise<{ added: Found; unlinked: number }> => {
    const pending = await search("pmc", `#${added.key} AND ${HAS_PMID} NOT ${LINKED}`, W, unlinkedCheckMax);
    if (pending.count === 0) return { added, unlinked: 0 };
    if (pending.count > unlinkedCheckMax) return { added, unlinked: pending.count };
    searches++;
    const summaries = await pmcSummaries(pending.ids);
    const byPmid = new Map<string, string>();
    for (const uid of pending.ids) { const pmid = summaries[uid]?.pubmedId; if (pmid) byPmid.set(pmid, uid); }
    if (!byPmid.size) return { added, unlinked: 0 };
    const found = await search("pubmed", `#${pubmed.key} AND (${[...byPmid.keys()].map(p => `${p}[uid]`).join(" OR ")})`, W, byPmid.size);
    const shared = found.ids.map(p => byPmid.get(p)).filter((u): u is string => !!u);
    if (!shared.length) return { added, unlinked: 0 };
    return { added: await search("pmc", `#${added.key} NOT (${shared.map(u => `${u}[uid]`).join(" OR ")})`, W), unlinked: 0 };
  };

  if (pmc.count === 0) return result("added", null, 0, 0);
  // Nothing in PubMed to match: every PMC record is added
  if (pubmed.count === 0) return finish(pmc, false);

  // The PMC records left once those the PubMed search also finds (set `shared`) are taken out
  const without = (shared: string | null): Promise<Found> | Found =>
    shared ? search("pmc", `#${pmc.key} NOT #${shared}`, W) : pmc;

  if (pubmed.count <= linkLimit) {
    return finish(await without(await link("pubmed", "pmc", pubmed.key, W)), true);
  }

  const twins = await search("pmc", `#${pmc.key} AND ${LINKED}`, W);
  if (twins.count > linkLimit) {
    const lone = await alone(pmc);
    return result("not-in-pubmed", lone, null, lone.count);
  }
  let shared: string | null = null;
  if (twins.count > 0) {
    const across = await link("pmc", "pubmed", twins.key, W);
    if (across) {
      const both = await search("pubmed", `#${across} AND #${pubmed.key}`, W);
      if (both.count > 0) shared = await link("pubmed", "pmc", both.key, W);
    }
  }
  return finish(await without(shared), true);
}

/** One page of a set NCBI holds, as full PubMed Central records, most relevant first. */
export async function fullTextPage(set: HistorySet, page: number, pageSize: number): Promise<Article[]> {
  const found = await historySearch("pmc", `#${set.key}`, set.webEnv, (page - 1) * pageSize, pageSize);
  return found.ids.length ? pmcFetchByUids(found.ids) : [];
}
