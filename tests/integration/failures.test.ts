// A database that does not answer must never read as "nothing found".
//
// Each test here simulates a failure and checks what the reader is told. The
// faults are the ones seen in practice: no connection, an error status, NCBI's
// 200 carrying an ERROR, and a web page in place of data.
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { payload, startHarness, type Harness } from "../helpers/harness.js";
import { ctJson, efetchXml, ericJson, esearchErrorJson, esearchJson, installMockFetch, type MockFetch, type MockRoute } from "../helpers/mock-fetch.js";

let h: Harness;
let mock: MockFetch | undefined;
before(async () => { h = await startHarness({ ui: false }); });
after(async () => { await h.close(); });
afterEach(() => { mock?.restore(); mock = undefined; });
const call = async (name: string, args: Record<string, unknown>) => payload(await h.client.callTool({ name, arguments: args }));

const NO_RECALL = /^The recall check could not run, so this says nothing about the query: /;
const PAGE = "<html><body>Down for maintenance</body></html>";

// ── Recall ──────────────────────────────────────────────────────────────────

for (const [source, seed, route, reason] of [
  ["pubmed", "111", { match: "esearch.fcgi", reject: "fetch failed" }, /Could not reach NCBI\. /],
  ["pubmed", "111", { match: "esearch.fcgi", body: esearchErrorJson("Search Backend failed") }, /Search Backend failed$/],
  ["pubmed", "111", { match: "esearch.fcgi", body: PAGE }, /malformed response from NCBI$/],
  ["pmc", "PMC111", { match: "esearch.fcgi", body: esearchErrorJson("Search Backend failed") }, /Search Backend failed$/],
  ["eric", "EJ1", { match: "api.ies.ed.gov", status: 503 }, /ERIC returned HTTP 503$/],
  ["eric", "EJ1", { match: "api.ies.ed.gov", body: PAGE }, /ERIC sent a reply that could not be read/],
  ["trials", "NCT00000001", { match: "clinicaltrials.gov", status: 500, body: PAGE }, /ClinicalTrials\.gov returned HTTP 500$/],
] as Array<[string, string, MockRoute, RegExp]>) {
  test(`recall on ${source} is not reported as 0% when the search fails (${route.reject ?? route.status ?? route.body!.slice(0, 40)})`, async () => {
    mock = installMockFetch([route]);
    const r = await call("reviewseed_validate_recall", { source, query: "x", seedIds: [seed] });
    assert.match(r.error, NO_RECALL);
    assert.match(r.error, reason);
    assert.equal(r.recall, undefined);
    assert.equal(r.missed, undefined);
  });
}

const POOL = { keywords: ["a", "b", "c"], mesh: [], eric: [], queries: [], ericQueries: [], ctQueries: [] };
test("a term whose leave-one-out search fails is not tested, and the recall figure is kept", async () => {
  mock = installMockFetch([
    { match: "esearch.fcgi", sequence: [
      { body: esearchJson(["111"]) },                            // the query
      { body: esearchJson(["111"]) },                            // without a
      { body: esearchErrorJson("Search Backend failed") },       // without b
      { body: esearchJson([]) },                                 // without c
    ] },
    { match: "efetch.fcgi", body: efetchXml([{ pmid: "111" }]) },
  ]);
  const r = await call("reviewseed_validate_recall", {
    source: "pubmed", query: '"a"[tiab] OR "b"[tiab] OR "c"[tiab]', seedIds: ["111"], pool: POOL, leaveOneOut: true,
  });
  assert.equal(r.recall, 1);
  assert.deepEqual(r.criticality.map((c: any) => [c.term, c.critical]), [["a", false], ["b", null], ["c", true]]);
  assert.match(r.criticality[1].note, /^Not tested: .*Search Backend failed/);
  assert.deepEqual(r.prunable, ["a"]);
});

// ── Evidence map ────────────────────────────────────────────────────────────

test("a failed cell of the evidence map is null and named as failed, never a gap", async () => {
  mock = installMockFetch([
    { match: "esearch.fcgi", sequence: [
      { body: esearchJson(["1"], 10) }, { body: esearchErrorJson("Search Backend failed") }, { body: esearchJson(["1"], 7) },
    ] },
    { match: "efetch.fcgi", body: efetchXml([{ pmid: "1" }]) },
  ]);
  const r = await call("reviewseed_evidence_map", {
    source: "pubmed", concepts: [{ label: "a", kind: "keyword" }, { label: "b", kind: "keyword" }],
  });
  assert.deepEqual(r.cells, { "0:0": 10, "0:1": null, "1:0": null, "1:1": 7 });
  assert.deepEqual(r.zeros, []);
  assert.equal(r.failed, 1);
  assert.match(r.note, /1 of 3 searches failed \(Search Backend failed\); their cells are null, which is not a zero/);
});

test("compare_queries gives no total for a variant that failed", async () => {
  mock = installMockFetch([
    { match: "esearch.fcgi", sequence: [{ body: esearchJson(["1"], 10) }, { body: esearchErrorJson("Search Backend failed") }, { status: 500 }] },
    { match: "efetch.fcgi", body: efetchXml([{ pmid: "1" }]) },
  ]);
  const r = await call("reviewseed_compare_queries", {
    source: "pubmed", queries: [{ label: "ok", query: "a" }, { label: "refused", query: "b" }, { label: "down", query: "c" }],
  });
  assert.deepEqual(r.comparison.map((c: any) => [c.label, c.total, c.error]), [
    ["ok", 10, undefined], ["refused", null, "Search Backend failed"], ["down", null, "esearch HTTP 500"],
  ]);
});

// ── Citation lookup ─────────────────────────────────────────────────────────

test("a DOI PubMed did not answer for is not checked; one it has no record for is not found", async () => {
  mock = installMockFetch([
    { match: "esearch.fcgi", sequence: [
      { body: esearchJson(["111"]) }, { body: esearchJson([]) }, { body: esearchErrorJson("Search Backend failed") },
    ] },
    { match: "efetch.fcgi", body: efetchXml([{ pmid: "111" }]) },
    { match: "api.openalex.org", body: '{"results":[]}' },
  ]);
  const r = await call("reviewseed_lookup", { source: "pubmed", text: "10.1000/a\n10.1000/b\n10.1000/c" });
  assert.equal(r.error, undefined);
  assert.deepEqual(r.unmatched.map((u: any) => [u.text, u.reason]), [["10.1000/b", "not-found"], ["10.1000/c", "unchecked"]]);
  assert.equal(r.unmatchedSummary, "1 pasted entry matched nothing. 1 pasted entry could not be checked, because the request failed.");
});

const TITLE = "A reference with no identifier in it but a long title";
const DOWN: Array<[string, string, MockRoute, RegExp]> = [
  ["pubmed", "10.1000/a", { match: "esearch.fcgi", status: 429 }, /^esearch HTTP 429$/],
  ["pubmed", TITLE, { match: "esearch.fcgi", reject: "fetch failed" }, /^Could not reach NCBI/],
  ["pmc", "PMID 11111111", { match: "esearch.fcgi", body: esearchErrorJson("Search Backend failed") }, /^Search Backend failed$/],
  ["pmc", TITLE, { match: "esearch.fcgi", status: 500 }, /^esearch HTTP 500$/],
  ["eric", TITLE, { match: "api.ies.ed.gov", status: 503 }, /^ERIC returned HTTP 503$/],
  ["trials", "NCT00000001", { match: "clinicaltrials.gov", status: 500, body: PAGE }, /^ClinicalTrials\.gov returned HTTP 500$/],
  ["trials", TITLE, { match: "clinicaltrials.gov", body: PAGE }, /^ClinicalTrials\.gov sent a reply that could not be read/],
];
for (const [source, text, route, reason] of DOWN) {
  test(`a ${source} lookup of ${text.slice(0, 13)} says why nothing came back when the service is down`, async () => {
    mock = installMockFetch([route]);
    const r = await call("reviewseed_lookup", { source, text });
    assert.match(r.error, reason);
    assert.deepEqual(r.unmatched.map((u: any) => u.reason), ["unchecked"]);
    assert.equal(r.unchecked, 1);
  });
}

test("an ERIC lookup by accession number fails as a whole, since one request covers the list", async () => {
  mock = installMockFetch([{ match: "api.ies.ed.gov", status: 503 }]);
  const r = await call("reviewseed_lookup", { source: "eric", text: "EJ1234567\nED765432" });
  assert.deepEqual(r, { error: "ERIC returned HTTP 503" });
});

test("a long list stops asking a service that is down, instead of trying every line", async () => {
  mock = installMockFetch([{ match: "esearch.fcgi", status: 500 }]);
  const r = await call("reviewseed_lookup", { source: "pubmed", text: Array.from({ length: 20 }, (_, i) => `10.1000/${i}`).join("\n") });
  assert.equal(mock.callsMatching("esearch.fcgi").length, 2);
  assert.equal(r.unchecked, 20);
});

test("one batch of trials failing leaves the other batch's records, and only its own ids unchecked", async () => {
  const ids = Array.from({ length: 51 }, (_, i) => `NCT${String(i + 1).padStart(8, "0")}`);
  mock = installMockFetch([{ match: "clinicaltrials.gov", sequence: [
    { body: ctJson(ids.slice(0, 50).map(nctId => ({ nctId }))) }, { status: 500 },
  ] }]);
  const r = await call("reviewseed_lookup", { source: "trials", text: ids.join("\n"), detail: "brief" });
  assert.equal(r.articles.length, 50);
  assert.deepEqual(r.unmatched.map((u: any) => [u.text, u.reason]), [[ids[50], "unchecked"]]);
});

test("records PubMed answers for with a web page are a failure, not an empty list", async () => {
  mock = installMockFetch([{ match: "esearch.fcgi", body: esearchJson(["111"]) }, { match: "efetch.fcgi", body: PAGE }]);
  const r = await call("reviewseed_search", { source: "pubmed", query: "x" });
  assert.match(r.error, /^NCBI sent a reply that could not be read/);
});

test("a deeper page of trials reports the failure on the way there, not 'No further pages'", async () => {
  mock = installMockFetch([{ match: "clinicaltrials.gov", status: 500, body: PAGE }]);
  const r = await call("reviewseed_search", { source: "trials", query: "a query no other test pages through", page: 3 });
  assert.equal(r.error, "ClinicalTrials.gov returned HTTP 500");
});

// ── MeSH vocabulary and terminology drift ───────────────────────────────────

for (const [name, route, reason] of [
  ["an error status", { match: "id.nlm.nih.gov", status: 503 }, /NLM's MeSH service is having trouble \(HTTP 503\)/],
  ["no connection", { match: "id.nlm.nih.gov", reject: "fetch failed" }, /Could not reach NLM's MeSH service/],
  ["a web page", { match: "id.nlm.nih.gov", body: PAGE }, /NLM's MeSH service sent a reply that could not be read/],
] as Array<[string, MockRoute, RegExp]>) {
  test(`${name} from NLM is not "no such heading"`, async () => {
    mock = installMockFetch([route]);
    const found = await call("reviewseed_vocab_search", { vocab: "mesh", query: "mindfulness" });
    assert.match(found.error, reason);
    assert.equal(found.rows, undefined);
    const details = await call("reviewseed_vocab_details", { vocab: "mesh", label: "Mindfulness" });
    assert.match(details.error, reason);
    assert.equal(details.scopeNoteStatus, undefined);
    const drift = await call("reviewseed_terminology_drift", { headings: [{ label: "Mindfulness", id: "D064866" }, { label: "Yoga" }], coverageFrom: 1990 });
    assert.deepEqual(drift.counts, { gap: 0, covered: 0, baseline: 0, unknown: 2 });
    assert.equal(drift.summary, "None of the 2 headings could be checked, so this says nothing about coverage gaps.");
    assert.match(drift.findings[0].message, /was not checked\. Run the check again/);
    assert.match(drift.lookupError, reason);
  });
}

test("headings NLM did find are kept when its synonym search fails", async () => {
  mock = installMockFetch([
    { match: "lookup/descriptor", body: JSON.stringify([{ resource: "http://id.nlm.nih.gov/mesh/D064866", label: "Mindfulness" }]) },
    { match: "lookup/term", status: 500 },
  ]);
  const r = await call("reviewseed_vocab_search", { vocab: "mesh", query: "mindfulness" });
  assert.deepEqual(r, { rows: [{ id: "D064866", label: "Mindfulness", via: null }] });
});

// ── Time limits ─────────────────────────────────────────────────────────────

test("every database has a time limit, and a search past it is not sent again", async () => {
  const original = globalThis.fetch;
  const before = process.env.REVIEWSEED_TIMEOUT_MS;
  process.env.REVIEWSEED_TIMEOUT_MS = "30";
  let sent = 0;
  globalThis.fetch = ((_url: unknown, init?: RequestInit) => new Promise((_resolve, reject) => {
    sent++;
    init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
  })) as typeof fetch;
  try {
    for (const [source, name] of [["pubmed", "NCBI"], ["pmc", "NCBI"], ["eric", "ERIC"], ["trials", "ClinicalTrials.gov"]]) {
      sent = 0;
      const r = await call("reviewseed_search", { source, query: "x" });
      assert.match(r.error, new RegExp(`^${name.replace(".", "\\.")} did not answer within`), source);
      assert.equal(sent, 1, source);
    }
    sent = 0;
    const s = await call("reviewseed_snowball", { pmids: ["111"] });
    assert.match(s.error, /^OpenAlex did not answer within/);
    assert.equal(sent, 1);
  } finally {
    globalThis.fetch = original;
    if (before === undefined) delete process.env.REVIEWSEED_TIMEOUT_MS; else process.env.REVIEWSEED_TIMEOUT_MS = before;
  }
});

test("an ERIC search that finds nothing is still just that", async () => {
  mock = installMockFetch([{ match: "api.ies.ed.gov", body: ericJson([]) }]);
  const r = await call("reviewseed_validate_recall", { source: "eric", query: "x", seedIds: ["EJ1"] });
  assert.equal(r.recall, 0);
  assert.deepEqual(r.missed, ["EJ1"]);
});
