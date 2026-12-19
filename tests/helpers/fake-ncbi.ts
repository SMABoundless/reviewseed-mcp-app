// A small NCBI for the "what full text adds" tests: it holds record sets the
// way NCBI's history server does and answers the searches and links the
// runner sends, by working them out on real sets of records. A test then
// checks what the comparison concludes, not which addresses it called.
//
// It knows only the forms of search the runner writes:
//   the two literal queries, "#k", "#a NOT #b", "#a AND #b",
//   "#a NOT 1:99999999[pmid]", "#a AND pmc pubmed[sb]",
//   "#a AND 1:99999999[pmid] NOT pmc pubmed[sb]",
//   "#a NOT (1[uid] OR 2[uid])" in PMC and "#a AND (1[uid] OR 2[uid])" in PubMed.
// Anything else fails the test loudly.
import { efetchXml, pmcJatsXml, pmcSummaryJson } from "./mock-fetch.js";

export interface PmcRecord {
  /** The PMCID's number */
  uid: string;
  /** Its PubMed record, if it has one */
  pmid?: string;
  /** Whether NCBI has linked it to that PubMed record yet (default true when it has a PMID) */
  linked?: boolean;
}

export interface FakeNcbi {
  /** Every link request, with the size of the set it carried */
  links: Array<{ from: string; to: string; size: number }>;
  /** Every search term asked for, in order */
  terms: string[];
  /** Forget every set, as NCBI does when it lets a session go */
  expire(): void;
  restore(): void;
}

type Db = "pmc" | "pubmed";

export function installFakeNcbi(opts: {
  /** What PubMed Central holds that the PMC query finds */
  pmcQuery: string;
  pmcRecords: PmcRecord[];
  /** The PMIDs the PubMed query finds */
  pubmedQuery: string;
  pubmedIds: string[];
  /** Fail the link service: it answers with an empty body */
  failLinks?: boolean;
}): FakeNcbi {
  const original = globalThis.fetch;
  const byUid = new Map(opts.pmcRecords.map(r => [r.uid, r]));
  const isLinked = (r: PmcRecord | undefined) => !!r?.pmid && r.linked !== false;
  let sets = new Map<string, { db: Db; ids: Set<string> }>();
  let next = 0;
  const links: FakeNcbi["links"] = [];
  const terms: string[] = [];
  const WEBENV = "MCID_fake";

  const store = (db: Db, ids: Iterable<string>) => {
    const key = String(++next);
    sets.set(key, { db, ids: new Set(ids) });
    return key;
  };
  const get = (db: Db, key: string) => {
    const s = sets.get(key);
    if (!s || s.db !== db) return null;
    return s.ids;
  };
  const uidList = (s: string) => [...s.matchAll(/(\d+)\[uid\]/g)].map(m => m[1]);

  function evaluate(db: Db, term: string): Set<string> | null {
    if (db === "pmc" && term === opts.pmcQuery) return new Set(opts.pmcRecords.map(r => r.uid));
    if (db === "pubmed" && term === opts.pubmedQuery) return new Set(opts.pubmedIds);
    let m: RegExpMatchArray | null;
    if ((m = term.match(/^#(\d+)$/))) return get(db, m[1]);
    if ((m = term.match(/^#(\d+) (AND|NOT) #(\d+)$/))) {
      const a = get(db, m[1]), b = get(db, m[3]);
      if (!a || !b) return null;
      return new Set([...a].filter(x => m![2] === "AND" ? b.has(x) : !b.has(x)));
    }
    if (db === "pmc" && (m = term.match(/^#(\d+) NOT 1:99999999\[pmid\]$/))) {
      const a = get(db, m[1]); return a && new Set([...a].filter(u => !byUid.get(u)?.pmid));
    }
    if (db === "pmc" && (m = term.match(/^#(\d+) AND pmc pubmed\[sb\]$/))) {
      const a = get(db, m[1]); return a && new Set([...a].filter(u => isLinked(byUid.get(u))));
    }
    if (db === "pmc" && (m = term.match(/^#(\d+) AND 1:99999999\[pmid\] NOT pmc pubmed\[sb\]$/))) {
      const a = get(db, m[1]); return a && new Set([...a].filter(u => byUid.get(u)?.pmid && !isLinked(byUid.get(u))));
    }
    if (db === "pmc" && (m = term.match(/^#(\d+) NOT \((.*)\)$/))) {
      const a = get(db, m[1]); const out = new Set(uidList(m[2]));
      return a && new Set([...a].filter(u => !out.has(u)));
    }
    if (db === "pubmed" && (m = term.match(/^#(\d+) AND \((.*)\)$/))) {
      const a = get(db, m[1]); const want = new Set(uidList(m[2]));
      return a && new Set([...a].filter(p => want.has(p)));
    }
    throw new Error(`fake NCBI: no rule for ${db} search ${term}`);
  }

  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : String(input));
    const q = url.searchParams;
    const path = url.pathname.split("/").pop();

    if (path === "esearch.fcgi") {
      const db = q.get("db") as Db;
      const term = q.get("term") ?? "";
      terms.push(`${db}: ${term}`);
      const ids = evaluate(db, term);
      // What NCBI says about a set it no longer holds
      if (!ids) return json({ esearchresult: { count: "0", querykey: "-1", webenv: WEBENV, idlist: [], warninglist: { outputmessages: [`Wrong subquery ${term}`, "No items found."] } } });
      const key = store(db, ids);
      const start = Number(q.get("retstart") ?? 0), max = Number(q.get("retmax") ?? 0);
      return json({ esearchresult: { count: String(ids.size), querykey: key, webenv: WEBENV, idlist: [...ids].slice(start, start + max) } });
    }
    if (path === "elink.fcgi") {
      const from = q.get("dbfrom") as Db, to = q.get("db") as Db;
      const ids = get(from, q.get("query_key") ?? "");
      if (opts.failLinks || !ids) return new Response("", { status: 200 });
      links.push({ from, to, size: ids.size });
      const across = from === "pubmed"
        ? opts.pmcRecords.filter(r => isLinked(r) && ids.has(r.pmid!)).map(r => r.uid)
        : [...ids].map(u => byUid.get(u)).filter(r => isLinked(r)).map(r => r!.pmid!);
      const set: Record<string, unknown> = { dbfrom: from, ids: [...ids], webenv: WEBENV };
      if (across.length) set.linksetdbhistories = [{ dbto: to, linkname: `${from}_${to}`, querykey: store(to, across) }];
      return json({ linksets: [set] });
    }
    if (path === "esummary.fcgi" && q.get("db") === "pmc") {
      const uids = (q.get("id") ?? "").split(",").filter(Boolean);
      return new Response(pmcSummaryJson(uids.map(uid => ({ uid, pmid: byUid.get(uid)?.pmid, title: `PMC record ${uid}` }))), { status: 200 });
    }
    if (path === "efetch.fcgi" && q.get("db") === "pubmed") {
      const pmids = (q.get("id") ?? "").split(",").filter(Boolean);
      return new Response(efetchXml(pmids.map(pmid => ({ pmid, title: `PubMed record ${pmid}` }))), { status: 200 });
    }
    if (path === "efetch.fcgi" && q.get("db") === "pmc") {
      const uids = (q.get("id") ?? "").split(",").filter(Boolean);
      return new Response(pmcJatsXml(uids.map(uid => ({ uid }))), { status: 200 });
    }
    throw new Error(`fake NCBI: no route for ${url.pathname}?${q}`);
  }) as typeof fetch;

  return {
    links, terms,
    expire: () => { sets = new Map(); },
    restore: () => { globalThis.fetch = original; },
  };
}
