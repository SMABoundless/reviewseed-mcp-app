// Tool-level integration: a real MCP client talking to the real server over
// InMemoryTransport, with all upstream HTTP stubbed. Deterministic and
// offline — no rate limits, no upstream flakiness.
import { test, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { startHarness, payload, type Harness } from "../helpers/harness.js";
import { SNOWBALL_MAX_SEEDS } from "../../server/snowball-run.js";
import { installFakeNcbi, type FakeNcbi } from "../helpers/fake-ncbi.js";
import {
  installMockFetch, esearchJson, esearchErrorJson, efetchXml, efetchXmlWithBooks, ericJson, ctJson,
  pmcSummaryJson, pmcJatsXml,
  type MockFetch, type MockRoute,
} from "../helpers/mock-fetch.js";

let h: Harness;
let mock: MockFetch | undefined;

before(async () => { h = await startHarness(); });
after(async () => { await h.close(); });
beforeEach(() => { mock = undefined; });
afterEach(() => { mock?.restore(); });

const call = (name: string, args: Record<string, unknown> = {}) =>
  h.client.callTool({ name, arguments: args });

// ── Tool surface ────────────────────────────────────────────────────────────

test("exposes exactly the expected tool set", async () => {
  const { tools } = await h.client.listTools();
  assert.deepEqual(tools.map(t => t.name).sort(), [
    "reviewseed_advanced_search",
    "reviewseed_assemble_query",
    "reviewseed_author_search",
    "reviewseed_compare_queries",
    "reviewseed_crosswalk",
    "reviewseed_evidence_map",
    "reviewseed_export_records",
    "reviewseed_full_text_adds",
    "reviewseed_hedges",
    "reviewseed_lint_query",
    "reviewseed_lookup",
    "reviewseed_open",
    "reviewseed_pmc_passages",
    "reviewseed_protocol",
    "reviewseed_receipt",
    "reviewseed_search",
    "reviewseed_snowball",
    "reviewseed_terminology_drift",
    "reviewseed_translate_query",
    "reviewseed_validate_recall",
    "reviewseed_vocab_details",
    "reviewseed_vocab_search",
  ]);
});

test("the server introduces itself: every tool is named in its instructions", async () => {
  const instructions = h.client.getInstructions() ?? "";
  const { tools } = await h.client.listTools();
  for (const tool of tools) {
    // A whole name, so that reviewseed_search does not pass for another tool that starts the same way
    assert.match(instructions, new RegExp(`\\b${tool.name}\\b(?!_)`), `${tool.name} is in the instructions`);
  }
  assert.match(instructions, /four sources/);
  assert.match(instructions, /pmc \(PubMed Central, the only one that searches full text/);
  assert.match(instructions, /trials \(ClinicalTrials\.gov\) and eric/);
  assert.match(instructions, new RegExp(`up to ${SNOWBALL_MAX_SEEDS} PubMed or PubMed Central records`));
  // Short, because every conversation carries it and a host may cut what runs long
  assert.ok(instructions.length < 2000, `${instructions.length} characters`);
});

test("open/search/lookup/advanced_search/snowball/full_text_adds share one UI resourceUri; the rest are headless", async () => {
  const { tools } = await h.client.listTools();
  const uiFor = (n: string) => (tools.find(t => t.name === n) as any)?._meta?.ui?.resourceUri;
  const shared = ["reviewseed_open", "reviewseed_search", "reviewseed_lookup", "reviewseed_advanced_search", "reviewseed_snowball", "reviewseed_full_text_adds"];
  for (const n of shared) {
    assert.equal(uiFor(n), "ui://reviewseed/mcp-app.html", `${n} should render into the shared panel`);
  }
  for (const n of ["reviewseed_assemble_query", "reviewseed_compare_queries", "reviewseed_vocab_search", "reviewseed_translate_query", "reviewseed_validate_recall", "reviewseed_evidence_map", "reviewseed_lint_query", "reviewseed_hedges", "reviewseed_receipt", "reviewseed_export_records", "reviewseed_terminology_drift", "reviewseed_crosswalk", "reviewseed_protocol"]) {
    assert.equal(uiFor(n), undefined, `${n} is headless and should not claim the UI`);
  }
});

test("every tool is annotated read-only, and says whether it reaches an outside API", async () => {
  const { tools } = await h.client.listTools();
  const remote = new Set([
    "reviewseed_search", "reviewseed_lookup", "reviewseed_advanced_search", "reviewseed_vocab_search",
    "reviewseed_vocab_details", "reviewseed_author_search", "reviewseed_compare_queries",
    "reviewseed_terminology_drift", "reviewseed_evidence_map", "reviewseed_validate_recall",
    "reviewseed_snowball", "reviewseed_full_text_adds", "reviewseed_pmc_passages",
  ]);
  for (const t of tools) {
    assert.equal(t.annotations?.readOnlyHint, true, `${t.name} should be read-only`);
    assert.equal(t.annotations?.openWorldHint, remote.has(t.name), `${t.name} openWorldHint`);
  }
});

test("the UI resource declares the CSP + clipboard permissions the sandbox needs", async () => {
  const res = await h.client.readResource({ uri: "ui://reviewseed/mcp-app.html" });
  const meta = (res.contents[0] as any)._meta?.ui;
  assert.deepEqual(meta.csp.resourceDomains, ["https://fonts.googleapis.com", "https://fonts.gstatic.com"]);
  assert.deepEqual(meta.permissions, { clipboardWrite: {} });
});

// ── Search ──────────────────────────────────────────────────────────────────

test("pubmed search returns parsed articles with MeSH and keywords", async () => {
  mock = installMockFetch([
    { match: "esearch.fcgi", body: esearchJson(["111"], 42) },
    { match: "efetch.fcgi", body: efetchXml([{ pmid: "111", title: "Gabapentin trial", mesh: ["Neuralgia"], keywords: ["pain"] }]) },
  ]);
  const r = payload(await call("reviewseed_search", { source: "pubmed", query: "gabapentin" }));
  assert.equal(r.total, 42);
  assert.equal(r.articles[0].pmid, "111");
  assert.deepEqual(r.articles[0].mesh, ["Neuralgia"]);
  assert.deepEqual(r.articles[0].keywords, ["pain"]);
});

test("REGRESSION: a book among the results is returned in its place, not dropped", async () => {
  mock = installMockFetch([
    { match: "esearch.fcgi", body: esearchJson(["111", "222", "333"], 3) },
    { match: "efetch.fcgi", body: efetchXmlWithBooks([{ pmid: "111" }, { pmid: "333" }], [{ pmid: "222", title: "A Handbook of Pain" }]) },
  ]);
  const r = payload(await call("reviewseed_search", { source: "pubmed", query: "pain" }));
  assert.equal(r.total, 3);
  assert.deepEqual(r.articles.map((a: { pmid: string }) => a.pmid), ["111", "222", "333"]);
  assert.equal(r.articles[1].title, "A Handbook of Pain");
  assert.equal(r.articles[1].journal, "Test Press");
  assert.deepEqual(r.articles[1].authors, ["Roe R"]);
});

test("REGRESSION: a pasted PMID that belongs to a book is found, not reported as unmatched", async () => {
  mock = installMockFetch([
    { match: "efetch.fcgi", body: efetchXmlWithBooks([], [{ pmid: "42866500", title: "A Report" }]) },
  ]);
  const r = payload(await call("reviewseed_lookup", { source: "pubmed", text: "PMID: 42866500" }));
  assert.deepEqual(r.articles.map((a: { pmid: string }) => a.pmid), ["42866500"]);
  assert.deepEqual(r.unmatched ?? [], []);
});

test("a book and a chapter found by a search export as BOOK and CHAP, not as journal articles", async () => {
  mock = installMockFetch([
    { match: "esearch.fcgi", body: esearchJson(["111", "222", "333"], 3) },
    { match: "efetch.fcgi", body: efetchXmlWithBooks([{ pmid: "111" }], [
      { pmid: "222", title: "A Handbook of Pain" },
      { pmid: "333", title: "A Handbook of Pain", chapter: "Neuropathic pain" },
    ]) },
  ]);
  const found = payload(await call("reviewseed_search", { source: "pubmed", query: "pain" }));
  assert.deepEqual(found.articles.map((a: { kind?: string }) => a.kind), [undefined, "book", "chapter"]);
  assert.deepEqual(found.articles[2].authors, ["Poe P"]);

  const ris = payload(await call("reviewseed_export_records", { format: "ris", records: found.articles }));
  assert.deepEqual(ris.content.match(/^TY  - \w+/gm), ["TY  - JOUR", "TY  - BOOK", "TY  - CHAP"]);
  assert.match(ris.content, /TY  - BOOK\r\nTI  - A Handbook of Pain\r\nAU  - Roe, R\r\nPB  - Test Press\r\n/);
  assert.match(ris.content, /TY  - CHAP\r\nTI  - Neuropathic pain\r\nAU  - Poe, P\r\nT2  - A Handbook of Pain\r\n/);

  const bib = payload(await call("reviewseed_export_records", { format: "bibtex", records: found.articles }));
  assert.deepEqual(bib.content.match(/^@\w+/gm), ["@article", "@book", "@incollection"]);
});

test("the brief form of a search keeps `kind`, so a brief record still exports as a book", async () => {
  mock = installMockFetch([
    { match: "esearch.fcgi", body: esearchJson(["222"], 1) },
    { match: "efetch.fcgi", body: efetchXmlWithBooks([], [{ pmid: "222", title: "A Handbook of Pain" }]) },
  ]);
  const brief = payload(await call("reviewseed_search", { source: "pubmed", query: "pain", detail: "brief" }));
  assert.equal(brief.articles[0].kind, "book");
});

test("matchTerms annotates each result with why it matched", async () => {
  mock = installMockFetch([
    { match: "esearch.fcgi", body: esearchJson(["111"]) },
    { match: "efetch.fcgi", body: efetchXml([{ pmid: "111", title: "Gabapentin trial", mesh: ["Neuralgia"] }]) },
  ]);
  const r = payload(await call("reviewseed_search", {
    source: "pubmed", query: "x", matchTerms: ["Neuralgia", "Gabapentin", "absent-term"],
  }));
  assert.deepEqual(r.articles[0].matchedVia, ["Neuralgia", "Gabapentin"]);
});

test("an NCBI-side ERROR payload surfaces as a clean error, not a crash", async () => {
  mock = installMockFetch([{ match: "esearch.fcgi", body: esearchErrorJson("Search Backend failed") }]);
  const r = payload(await call("reviewseed_search", { source: "pubmed", query: "x" }));
  assert.equal(r.error, "Search Backend failed");
  assert.deepEqual(r.articles, []);
});

// The exact regression from the round-3 QA cycle: efetch returning a non-OK
// status used to reach DOMParser and throw "missing root element".
test("REGRESSION: a 429 on efetch reports the status, never 'missing root element'", async () => {
  mock = installMockFetch([
    { match: "esearch.fcgi", body: esearchJson(["111"]) },
    { match: "efetch.fcgi", sequence: [{ status: 429, body: "" }, { status: 429, body: "" }] },
  ]);
  const r = payload(await call("reviewseed_search", { source: "pubmed", query: "x" }));
  assert.match(r.error, /efetch HTTP 429/);
  assert.doesNotMatch(r.error, /missing root element/);
});

test("REGRESSION: a transient 429 is retried once and then succeeds", async () => {
  mock = installMockFetch([
    { match: "esearch.fcgi", body: esearchJson(["111"]) },
    { match: "efetch.fcgi", sequence: [
      { status: 429, body: "" },
      { status: 200, body: efetchXml([{ pmid: "111", title: "Recovered" }]) },
    ] },
  ]);
  const r = payload(await call("reviewseed_search", { source: "pubmed", query: "x" }));
  assert.equal(r.articles[0].title, "Recovered", "the retry's result should be used");
  assert.equal(mock.callsMatching("efetch.fcgi").length, 2, "expected exactly one retry");
});

test("eric search maps Solr docs into the shared article shape", async () => {
  mock = installMockFetch([{ match: "api.ies.ed.gov", body: ericJson([
    { id: "EJ123", title: "Reading study", author: ["Smith, J"], subject: ["Reading Comprehension"], description: "Abstract.", publicationdateyear: 2023, peerreviewed: "T" },
  ], 7) }]);
  const r = payload(await call("reviewseed_search", { source: "eric", query: "reading" }));
  assert.equal(r.total, 7);
  assert.equal(r.articles[0].pmid, "EJ123");
  assert.deepEqual(r.articles[0].eric, ["Reading Comprehension"]);
  assert.equal(r.articles[0].peerReviewed, true);
});

test("trials search maps v2 studies and lifts MeSH-derived terms into the shared pool", async () => {
  mock = installMockFetch([{ match: "clinicaltrials.gov", body: ctJson([
    { nctId: "NCT01234567", title: "Asthma trial", mesh: ["Asthma"] },
  ], 3) }]);
  const r = payload(await call("reviewseed_search", { source: "trials", query: "asthma" }));
  assert.equal(r.total, 3);
  assert.equal(r.articles[0].pmid, "NCT01234567");
  assert.deepEqual(r.articles[0].mesh, ["Asthma"]);
  assert.equal(r.articles[0].ctStatus, "Recruiting");
});

// ── Lookup ──────────────────────────────────────────────────────────────────

test("lookup resolves a pasted PMID", async () => {
  mock = installMockFetch([
    { match: "efetch.fcgi", body: efetchXml([{ pmid: "30567716", title: "Pasted article" }]) },
  ]);
  const r = payload(await call("reviewseed_lookup", { source: "pubmed", text: "PMID: 30567716" }));
  assert.equal(r.articles[0].pmid, "30567716");
});

test("lookup reports a clean message when nothing resolves", async () => {
  mock = installMockFetch([{ match: "eutils", body: esearchJson([]) }]);
  const r = payload(await call("reviewseed_lookup", { source: "pubmed", text: "nothing identifiable" }));
  assert.equal(r.error, "No articles found");
  assert.deepEqual(r.unmatched, [
    { text: "nothing identifiable", reason: "unrecognised", message: "No PMID or DOI recognised." },
  ]);
});

test("lookup with every entry matched carries no unmatched report", async () => {
  mock = installMockFetch([
    { match: "efetch.fcgi", body: efetchXml([{ pmid: "30567716", title: "Pasted article" }]) },
  ]);
  const r = payload(await call("reviewseed_lookup", { source: "pubmed", text: "30567716" }));
  assert.equal(r.articles.length, 1);
  assert.equal("unmatched" in r, false);
  assert.equal("unmatchedSummary" in r, false);
});

// The gap this closes: a pasted list came back one record short and nothing
// said which line was missing.
test("pubmed lookup names the identifier with no record and the entry it could not read", async () => {
  mock = installMockFetch([
    { match: "esearch.fcgi", body: esearchJson(["30567716"]) },
    { match: "efetch.fcgi", body: efetchXml([{ pmid: "30567716", title: "Pasted article" }]) },
  ]);
  const r = payload(await call("reviewseed_lookup", {
    source: "pubmed", text: "30567716\n10.1000/same-article.\n99999999\n99999999999",
  }));
  assert.deepEqual(r.articles.map((a: any) => a.pmid), ["30567716"]);
  assert.deepEqual(r.unmatched, [
    { text: "99999999", reason: "not-found", message: "PubMed has no record for 99999999." },
    { text: "99999999999", reason: "unrecognised", message: "No PMID or DOI recognised." },
  ]);
  assert.equal(r.unmatchedSummary, "2 pasted entries matched nothing.");
  // The DOI ended a sentence; the full stop must not reach PubMed.
  const doiCall = decodeURIComponent(mock.callsMatching("esearch.fcgi")[0].url);
  assert.ok(doiCall.includes("10.1000/same-article[doi]"), doiCall);
});

test("pubmed lookup reports a DOI that PubMed does not know", async () => {
  mock = installMockFetch([
    { match: "esearch.fcgi", body: esearchJson([]) },
    { match: "efetch.fcgi", body: efetchXml([{ pmid: "30567716", title: "Pasted article" }]) },
  ]);
  const r = payload(await call("reviewseed_lookup", { source: "pubmed", text: "30567716\n10.9999/not-in-pubmed" }));
  assert.deepEqual(r.unmatched, [
    { text: "10.9999/not-in-pubmed", reason: "not-found", message: "PubMed has no record for 10.9999/not-in-pubmed." },
  ]);
});

test("eric lookup reports a missing accession number and a DOI it cannot resolve", async () => {
  mock = installMockFetch([{ match: "api.ies.ed.gov", body: ericJson([
    { id: "EJ1234567", title: "Reading study", author: ["Smith, J"], subject: [], description: "", publicationdateyear: 2023, peerreviewed: "T" },
  ], 1) }]);
  const r = payload(await call("reviewseed_lookup", { source: "eric", text: "EJ1234567\nED999999\n10.1000/abc" }));
  assert.deepEqual(r.articles.map((a: any) => a.pmid), ["EJ1234567"]);
  assert.deepEqual(r.unmatched, [
    { text: "ED999999", reason: "not-found", message: "ERIC has no record for ED999999." },
    { text: "10.1000/abc", reason: "unrecognised", message: "No EJ or ED number recognised." },
  ]);
});

// One filter.ids request used to carry every id with pageSize capped at 50, so
// the 51st onward never came back. Unmatched reporting would have blamed them.
test("trials lookup batches long id lists, and reports only ids that truly have no study", async () => {
  const ids = Array.from({ length: 60 }, (_, i) => `NCT${String(10000000 + i)}`);
  const study = (nctId: string) => ({ nctId, title: `Study ${nctId}`, mesh: [] });
  mock = installMockFetch([{ match: "clinicaltrials.gov", sequence: [
    { body: ctJson(ids.slice(0, 50).map(study), 50) },
    { body: ctJson(ids.slice(50, 59).map(study), 9) },   // the 60th has no study
  ] }]);
  const r = payload(await call("reviewseed_lookup", { source: "trials", text: ids.join("\n"), detail: "brief" }));
  assert.equal(mock.callsMatching("filter.ids").length, 2);
  assert.equal(r.articles.length, 59);
  assert.deepEqual(r.unmatched, [
    { text: ids[59], reason: "not-found", message: `ClinicalTrials.gov has no record for ${ids[59]}.` },
  ]);
});

// ── Advanced search ─────────────────────────────────────────────────────────

test("advanced_search with no rows lists that source's field options", async () => {
  const r = payload(await call("reviewseed_advanced_search", { source: "eric", rows: [] }));
  assert.ok(r.fields.some((f: any) => f.tag === "subject"), "ERIC should offer the subject field");
  assert.ok(!r.fields.some((f: any) => f.tag === "mh"), "ERIC must not offer PubMed's MeSH tag");
});

test("advanced_search assembles per-source syntax without running when run:false", async () => {
  const pm = payload(await call("reviewseed_advanced_search", {
    source: "pubmed", run: false,
    rows: [{ field: "au", value: "Hazan C" }, { field: "ti", value: "attachment", op: "AND" }],
  }));
  assert.equal(pm.query, '"Hazan C"[au] AND "attachment"[ti]');

  const ct = payload(await call("reviewseed_advanced_search", {
    source: "trials", run: false, rows: [{ field: "ConditionSearch", value: "heart failure" }],
  }));
  assert.equal(ct.query, 'AREA[ConditionSearch]"heart failure"');
});

// ── Author lists ─────────────────────────────────────────────────────────────
test("a full search result carries every author up to 100, then says the list was cut", async () => {
  const names = (n: number) => Array.from({ length: n }, (_, i) => `Doe${i}`);
  mock = installMockFetch([
    { match: "esearch.fcgi", body: esearchJson(["111", "222"]) },
    { match: "efetch.fcgi", body: efetchXml([{ pmid: "111", authors: names(100) }, { pmid: "222", authors: names(101) }]) },
  ]);
  const r = payload(await call("reviewseed_search", { source: "pubmed", query: "asthma" }));
  assert.equal(r.articles[0].authors.length, 100);
  assert.equal(r.articles[0].authors[99], "Doe99 J");
  assert.equal(r.articles[1].authors.length, 101);
  assert.equal(r.articles[1].authors[100], "et al.");
  const file = payload(await call("reviewseed_export_records", { format: "ris", records: r.articles }));
  assert.equal(file.content.match(/^AU {2}- /gm).length, 200);
  assert.match(file.authorsNote, /: 222\.$/);
});

// ── Brief records + scope notes by label ────────────────────────────────────
test("search with detail \"brief\" drops abstracts and trims authors, keeping the indexing", async () => {
  const rec = { pmid: "111", title: "T", abstract: "A long abstract. ".repeat(120), authors: ["A", "B", "C", "D", "E"], mesh: ["Asthma"], keywords: ["wheeze"] };
  const routes = [
    { match: "esearch.fcgi", body: esearchJson(["111"]) },
    { match: "efetch.fcgi", body: efetchXml([rec]) },
  ];
  mock = installMockFetch(routes);
  const full = payload(await call("reviewseed_search", { source: "pubmed", query: "asthma" }));
  mock.restore();
  mock = installMockFetch(routes);
  const brief = payload(await call("reviewseed_search", { source: "pubmed", query: "asthma", detail: "brief", matchTerms: ["abstract"] }));
  assert.ok(full.articles[0].abstract.length > 100, "full keeps the abstract");
  assert.equal(full.detail, undefined);
  assert.equal(brief.detail, "brief");
  assert.match(brief.note, /abstracts omitted/);
  assert.equal(brief.articles[0].abstract, "");
  assert.equal(brief.articles[0].authors.length, 4);
  assert.equal(brief.articles[0].authors[3], "et al.");
  assert.deepEqual(brief.articles[0].mesh, full.articles[0].mesh);
  assert.deepEqual(brief.articles[0].keywords, full.articles[0].keywords);
  // matchedVia reads the abstract, so it must be computed BEFORE the abstract is dropped.
  assert.deepEqual(brief.articles[0].matchedVia, ["abstract"]);
  assert.ok(JSON.stringify(brief).length < JSON.stringify(full).length / 2);
});

test("vocab_details finds the scope note from the label alone", async () => {
  mock = installMockFetch([
    { match: "lookup/descriptor", body: JSON.stringify([{ resource: "http://id.nlm.nih.gov/mesh/D064866", label: "Mindfulness" }]) },
    { match: "lookup/details", body: JSON.stringify({ terms: [{ label: "Mindfulness" }, { label: "Mindful Awareness" }] }) },
    { match: "scopeNote", body: JSON.stringify({ results: { bindings: [{ note: { value: "A psychological state of awareness." } }] } }) },
    { match: "sparql", body: JSON.stringify({ results: { bindings: [] } }) },
  ]);
  const r = payload(await call("reviewseed_vocab_details", { vocab: "mesh", label: "Mindfulness" }));
  assert.equal(r.id, "D064866");
  assert.equal(r.scopeNote, "A psychological state of awareness.");
  assert.equal(r.scopeNoteStatus, undefined);
});

test("an NLM request that never answers is reported as a timeout, not as 'no such heading'", async () => {
  // A fetch that only settles when its abort signal fires — NLM accepting the
  // connection and then saying nothing.
  const original = globalThis.fetch;
  const before = process.env.REVIEWSEED_MESH_TIMEOUT_MS;
  process.env.REVIEWSEED_MESH_TIMEOUT_MS = "30";
  globalThis.fetch = ((_url: unknown, init?: RequestInit) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
  })) as typeof fetch;
  try {
    const started = Date.now();
    const details = payload(await call("reviewseed_vocab_details", { vocab: "mesh", label: "Mindfulness" }));
    const search = payload(await call("reviewseed_vocab_search", { vocab: "mesh", query: "mindfulness" }));
    assert.ok(Date.now() - started < 2000, "returns promptly instead of hanging");
    assert.match(details.error, /did not respond within/);
    assert.equal(details.scopeNoteStatus, undefined, "must not claim the heading doesn't exist");
    assert.match(search.error, /did not respond within/);
    assert.equal(search.rows, undefined, "must not report an empty result list");
  } finally {
    globalThis.fetch = original;
    if (before === undefined) delete process.env.REVIEWSEED_MESH_TIMEOUT_MS; else process.env.REVIEWSEED_MESH_TIMEOUT_MS = before;
  }
});

test("vocab_details explains an empty scope note instead of returning a bare blank", async () => {
  mock = installMockFetch([
    { match: "lookup/descriptor", body: "[]" },
    { match: "sparql", body: JSON.stringify({ results: { bindings: [] } }) },
  ]);
  const r = payload(await call("reviewseed_vocab_details", { vocab: "mesh", label: "Not A Heading" }));
  assert.equal(r.scopeNote, "");
  assert.match(r.scopeNoteStatus, /No MeSH heading is named exactly/);
});

// ── Assemble query (headless) ───────────────────────────────────────────────

test("assemble_query builds a boolean string with no UI and no network", async () => {
  const r = payload(await call("reviewseed_assemble_query", {
    source: "pubmed", mode: "boolean",
    pool: { keywords: ["gabapentin"], mesh: ["Neuralgia"], eric: [], queries: [], ericQueries: [], ctQueries: [] },
  }));
  assert.equal(r.query, '"gabapentin"[tiab] OR "Neuralgia"[MeSH Terms]');
});

// Pins the OR/OR/OR operator defaults (keywords and headings for one concept
// are alternatives, so the groups are OR'd too) when booleanOpts is omitted entirely.
// Two layers supply them: the schema (.prefault({}) in server.ts — zod 4's
// .default({}) skips nested defaults) and buildBooleanQuery's own `??`
// fallbacks. This guards the end result if either layer changes.
test("assemble_query applies every booleanOpts default when booleanOpts is omitted", async () => {
  const r = payload(await call("reviewseed_assemble_query", {
    source: "pubmed",
    pool: { keywords: ["heart attack", "myocardial infarction"], mesh: ["Myocardial Infarction", "Angina Pectoris"] },
  }));
  assert.equal(r.query,
    '("heart attack"[tiab] OR "myocardial infarction"[tiab]) OR ' +
    '("Myocardial Infarction"[MeSH Terms] OR "Angina Pectoris"[MeSH Terms])');
});

test("assemble_query keeps a Custom framework's fourth concept instead of dropping it", async () => {
  // Custom allows 1-6 concept groups but its catalogue entry lists three. A term
  // in c4 used to vanish from the query with no error.
  const r = payload(await call("reviewseed_assemble_query", {
    source: "pubmed", mode: "framework",
    pool: { keywords: ["a", "b", "c", "d"] },
    framework: { key: "Custom", buckets: { c1: ["a"], c2: ["b"], c3: ["c"], c4: ["d"] } },
  }));
  assert.equal(r.query, '"a"[tiab]\nAND "b"[tiab]\nAND "c"[tiab]\nAND "d"[tiab]');
});

test("assemble_query in framework mode with no key lists all ten frameworks plus Custom", async () => {
  const r = payload(await call("reviewseed_assemble_query", {
    source: "pubmed", mode: "framework",
    pool: { keywords: [], mesh: [], eric: [], queries: [], ericQueries: [], ctQueries: [] },
  }));
  assert.equal(Object.keys(r.frameworks).length, 11);
  assert.ok(r.frameworks.PICO.buckets.length === 4);
});

test("REGRESSION: a fetch that REJECTS (no readable status) is still retried once", async () => {
  // The browser's version of a rate limit: NCBI's 429 has no CORS headers, so
  // fetch rejects and the status-based retry can never see it. Verified live on
  // 2026-07-31 as a bare "Failed to fetch" during a burst of calls.
  mock = installMockFetch([
    { match: "esearch.fcgi", sequence: [
      { reject: "Failed to fetch" },
      { body: esearchJson(["111"], 1) },
    ] },
    { match: "efetch.fcgi", body: efetchXml([{ pmid: "111", title: "Recovered" }]) },
  ]);
  const r = payload(await call("reviewseed_search", { source: "pubmed", query: "asthma" }));
  assert.equal(r.articles.length, 1, "the retry should have recovered the search");
  assert.equal(mock.callsMatching("esearch.fcgi").length, 2, "exactly one retry, not a loop");
});

// ── Tuning ladder via compare_queries ───────────────────────────────────────

test("compare_queries can generate the tuning ladder from a pool", async () => {
  mock = installMockFetch([
    { match: "esearch.fcgi", body: esearchJson(["1"], 10) },
    { match: "efetch.fcgi", body: efetchXml([{ pmid: "1" }]) },
  ]);
  const r = payload(await call("reviewseed_compare_queries", {
    source: "pubmed",
    autoFrom: { pool: { keywords: ["a", "b"], mesh: ["C"], eric: [], queries: [], ericQueries: [], ctQueries: [] } },
  }));
  const labels = r.comparison.map((c: any) => c.label);
  assert.equal(labels[0], "As built", "the baseline must be first");
  assert.ok(labels.includes("Subject headings only"));
  assert.ok(labels.includes("Free text only"));
  assert.equal(r.comparison.length, 6, "six rungs for a pool with two keywords and a heading");
});

test("compare_queries reports rungs it could not build, rather than dropping them", async () => {
  mock = installMockFetch([
    { match: "esearch.fcgi", body: esearchJson(["1"], 10) },
    { match: "efetch.fcgi", body: efetchXml([{ pmid: "1" }]) },
  ]);
  const r = payload(await call("reviewseed_compare_queries", {
    source: "pubmed",
    autoFrom: { pool: { keywords: ["only"], mesh: [], eric: [], queries: [], ericQueries: [], ctQueries: [] } },
  }));
  assert.ok(r.skipped.length >= 2, "a single-keyword pool cannot build most rungs");
  for (const s of r.skipped) assert.ok(s.reason.length > 15, `${s.key} was dropped without a reason`);
});

test("compare_queries still accepts hand-written variants", async () => {
  mock = installMockFetch([
    { match: "esearch.fcgi", body: esearchJson(["1"], 5) },
    { match: "efetch.fcgi", body: efetchXml([{ pmid: "1" }]) },
  ]);
  const r = payload(await call("reviewseed_compare_queries", {
    source: "pubmed",
    queries: [{ label: "tight", query: "a AND b" }, { label: "broad", query: "a OR b" }],
  }));
  assert.deepEqual(r.comparison.map((c: any) => c.label), ["tight", "broad"]);
  assert.equal(r.skipped, undefined, "nothing was skipped, so the field is absent");
});

test("compare_queries refuses a single variant, and says how to fix it", async () => {
  const r = payload(await call("reviewseed_compare_queries", {
    source: "pubmed",
    autoFrom: { pool: { keywords: [], mesh: ["Only"], eric: [], queries: [], ericQueries: [], ctQueries: [] } },
  }));
  assert.match(r.error, /at least two variants/);
});

// ── MeSH-ERIC crosswalk ─────────────────────────────────────────────────────

test("crosswalk finds an exact-label counterpart and rates it strong", async () => {
  const r = payload(await call("reviewseed_crosswalk", { headings: [{ label: "Distance Education" }] }));
  const m = r.results[0].matches.find((x: any) => x.descriptor === "Distance Education");
  assert.ok(m, "ERIC has this descriptor under the same label");
  assert.equal(m.confidence, "strong");
  assert.equal(r.thesaurusEdition, "2025");
});

test("REGRESSION: the Mindfulness/Metacognition fold is never rated strong", async () => {
  // ERIC has no Mindfulness descriptor; Metacognition lists it as a Use-For,
  // having absorbed the cognitive-psychology sense. Presenting that as certain
  // would send an education search badly wrong.
  const r = payload(await call("reviewseed_crosswalk", { headings: [{ label: "Mindfulness" }] }));
  const m = r.results[0].matches.find((x: any) => x.descriptor === "Metacognition");
  assert.ok(m, "the fold should still be surfaced — with its evidence");
  assert.notEqual(m.confidence, "strong");
  assert.match(m.evidence, /folds this concept INTO/);
});

test("crosswalk always carries the no-official-mapping caveat", async () => {
  const r = payload(await call("reviewseed_crosswalk", { headings: [{ label: "Asthma" }] }));
  assert.match(r.caveat, /No official MeSH–ERIC mapping exists/);
  assert.match(r.caveat, /the word can match while the concept does not/);
});

test("crosswalk reports finding nothing as a real answer", async () => {
  const r = payload(await call("reviewseed_crosswalk", {
    headings: [{ label: "Zzzz Nonexistent Heading" }],
  }));
  assert.equal(r.results[0].none, true);
  assert.equal(r.counts.withoutMatches, 1);
  assert.match(r.summary, /real answer/);
});

test("crosswalk uses entry terms to widen the search for a counterpart", async () => {
  const withOut = payload(await call("reviewseed_crosswalk", { headings: [{ label: "Relaxation Therapy" }] }));
  const withIn = payload(await call("reviewseed_crosswalk", {
    headings: [{ label: "Relaxation Therapy", entryTerms: ["Relaxation Training"] }],
  }));
  assert.ok(withIn.results[0].matches.length > withOut.results[0].matches.length,
    "an entry term that is itself an ERIC descriptor should surface a candidate");
});

// ── Terminology drift ───────────────────────────────────────────────────────

test("terminology_drift flags a heading that cannot reach the searched years", async () => {
  mock = installMockFetch([
    { match: "mesh/sparql", body: JSON.stringify({ results: { bindings: [
      { intro: { value: "2014-01-01" }, hist: { value: "2014" } },
    ] } }) },
  ]);
  const r = payload(await call("reviewseed_terminology_drift", {
    headings: [{ label: "Mindfulness", id: "D064866" }], coverageFrom: 1990,
  }));
  assert.equal(r.counts.gap, 1);
  assert.equal(r.findings[0].introducedYear, 2014);
  assert.match(r.findings[0].message, /Records from 1990–2013 were never indexed/);
  assert.match(r.summary, /gap in the indexing, not in the literature/);
});

test("terminology_drift names the earlier heading NLM says to use", async () => {
  mock = installMockFetch([
    { match: "mesh/sparql", body: JSON.stringify({ results: { bindings: [
      { intro: { value: "1990-01-01" }, hist: { value: "1990 (1983); use STRESS, PSYCHOLOGICAL 1983-1989" } },
    ] } }) },
  ]);
  const r = payload(await call("reviewseed_terminology_drift", {
    headings: [{ label: "Burnout, Professional", id: "D002055" }], coverageFrom: 1980,
  }));
  assert.deepEqual(r.findings[0].priorHeadings, [{ heading: "STRESS, PSYCHOLOGICAL", from: 1983, to: 1989 }]);
  assert.match(r.findings[0].message, /use STRESS, PSYCHOLOGICAL/);
});

test("terminology_drift exempts a heading from MEDLINE's own first year", async () => {
  mock = installMockFetch([
    { match: "mesh/sparql", body: JSON.stringify({ results: { bindings: [{ intro: { value: "1966-01-01" } }] } }) },
  ]);
  const r = payload(await call("reviewseed_terminology_drift", {
    headings: [{ label: "Asthma", id: "D001249" }], coverageFrom: null,
  }));
  assert.equal(r.findings[0].verdict, "baseline");
  assert.equal(r.counts.gap, 0);
});

test("terminology_drift reports an unknown rather than assuming a heading is safe", async () => {
  mock = installMockFetch([
    { match: "mesh/sparql", body: JSON.stringify({ results: { bindings: [] } }) },
  ]);
  const r = payload(await call("reviewseed_terminology_drift", {
    headings: [{ label: "Nonexistent", id: "D999999" }], coverageFrom: 2000,
  }));
  assert.equal(r.findings[0].verdict, "unknown");
  assert.match(r.findings[0].message, /MeSH Browser/);
});

test("terminology_drift with no date limit treats the search as reaching back indefinitely", async () => {
  mock = installMockFetch([
    { match: "mesh/sparql", body: JSON.stringify({ results: { bindings: [{ intro: { value: "2014-01-01" } }] } }) },
  ]);
  const r = payload(await call("reviewseed_terminology_drift", {
    headings: [{ label: "Mindfulness", id: "D064866" }], coverageFrom: null,
  }));
  assert.match(r.findings[0].message, /Records published before 2014/);
});

// ── Screening handoff ───────────────────────────────────────────────────────

const EXPORT_RECORDS = [
  { src: "pubmed", pmid: "1", doi: "10.1/a", title: "One", authors: ["Doe J"], journal: "J", year: "2024" },
  { src: "pubmed", pmid: "2", doi: "10.1/b", title: "Two", authors: ["Roe A"], journal: "J", year: "2023" },
  { src: "pubmed", pmid: "3", doi: "https://doi.org/10.1/A", title: "Dup of One", authors: ["Doe J"], year: "2024" },
];

test("export_records emits importable RIS and reports what it deduplicated", async () => {
  const r = payload(await call("reviewseed_export_records", { format: "ris", records: EXPORT_RECORDS }));
  assert.equal(r.exported, 2);
  assert.equal(r.duplicatesRemoved, 1);
  assert.deepEqual(r.removedIds, ["3"]);
  assert.ok(r.content.startsWith("TY  - JOUR\r\n"), "RIS must open with a TY tag and use CRLF");
  assert.ok(r.content.trimEnd().endsWith("ER  -"));
  assert.equal(r.filename, "reviewseed-records.ris");
});

test("export_records names the .bib extension for BibTeX, not .bibtex", async () => {
  const r = payload(await call("reviewseed_export_records", { format: "bibtex", records: EXPORT_RECORDS }));
  assert.equal(r.filename, "reviewseed-records.bib");
  assert.match(r.content, /^@article\{doe2024-1,/);
});

test("export_records CSV starts with a header row", async () => {
  const r = payload(await call("reviewseed_export_records", { format: "csv", records: EXPORT_RECORDS }));
  assert.ok(r.content.startsWith("id,type,title,authors,journal,year,doi,keywords,url,libkey\r\n"));
  // Universal LibKey form: every reader resolves to their own institution.
  assert.match(r.content, /https:\/\/libkey\.io\/1(,|\r)/);
  assert.ok(!/libkey\.io\/libraries\//.test(r.content), "must not pin one library");
});

test("export_records can be told not to deduplicate, and says so", async () => {
  const r = payload(await call("reviewseed_export_records", { records: EXPORT_RECORDS, dedupe: false }));
  assert.equal(r.exported, 3);
  assert.equal(r.duplicatesRemoved, 0);
  assert.match(r.dedupeNote, /skipped/i);
});

test("export_records returns PRISMA starting numbers AND what it cannot know", async () => {
  const r = payload(await call("reviewseed_export_records", {
    records: EXPORT_RECORDS,
    searchLog: [
      { at: "t1", source: "pubmed", query: "q", total: 90 },
      { at: "t2", source: "pubmed", query: "q2", total: 100 },
      { at: "t3", source: "eric", query: "e", total: 20 },
    ],
  }));
  assert.equal(r.prisma.identifiedTotal, 120, "latest search per database, not the sum of all searches");
  assert.equal(r.prisma.exported, 2);
  assert.equal(r.prisma.duplicatesRemoved, 1);
  assert.ok(r.prisma.notRecorded.some((s: string) => /screened/i.test(s)),
    "a partial flow diagram must say which numbers are missing");
});

test("export_records dedupe note refuses credit for cross-database deduplication", async () => {
  const r = payload(await call("reviewseed_export_records", { records: EXPORT_RECORDS }));
  assert.match(r.dedupeNote, /ACROSS databases/);
});

// ── Search protocol ─────────────────────────────────────────────────────────

const PROTOCOL_ARGS = {
  source: "pubmed",
  pool: { keywords: ["wheeze"], mesh: ["Asthma"] },
  termSources: { mesh: { Asthma: { ids: ["111", "222"], from: "seed" } }, keywords: { wheeze: { ids: [], from: "manual" } } },
  filters: ["Publication date: 2015-2025"],
  searchLog: [{ at: "2026-10-20T00:00:00.000Z", source: "pubmed", query: "x", total: 42 }],
};

test("protocol carries the query assemble_query would build, plus term yield", async () => {
  const p = payload(await call("reviewseed_protocol", PROTOCOL_ARGS));
  const q = payload(await call("reviewseed_assemble_query", { source: "pubmed", pool: PROTOCOL_ARGS.pool }));
  assert.equal(p.protocol.schema, "reviewseed.search-protocol/1");
  assert.equal(p.protocol.tool.surface, "mcp-app");
  assert.equal(p.protocol.query.string, q.query, "the two tools must agree on what was searched");
  assert.deepEqual(p.protocol.filters.summary, ["Publication date: 2015-2025"]);
  assert.deepEqual(p.protocol.seedRecords, ["111", "222"]);
  assert.deepEqual(p.termYield.uncorroborated, ["wheeze"], "a typed term with no source is reported, not hidden");
});

test("framework mode without a key is refused rather than guessed", async () => {
  const r = payload(await call("reviewseed_protocol", { ...PROTOCOL_ARGS, mode: "framework" }));
  assert.match(r.error, /framework\.key/);
});

test("a protocol from the tool feeds straight into a receipt", async () => {
  const { protocol } = payload(await call("reviewseed_protocol", PROTOCOL_ARGS));
  const r = payload(await call("reviewseed_receipt", { protocol }));
  assert.equal(r.schema, "reviewseed.receipt/1");
  assert.equal(r.total, 42);
});

// ── Reproducibility receipt ─────────────────────────────────────────────────

const RECEIPT_PROTOCOL = {
  schema: "reviewseed.search-protocol/1",
  generatedAt: "2026-08-01T12:00:00.000Z",
  tool: { name: "ReviewSeed", version: "test", surface: "mcp-app" },
  source: { key: "pubmed", label: "PubMed", platform: "NCBI E-utilities (unauthenticated)", api: "x" },
  query: { mode: "boolean", string: '"asthma"[tiab]', booleanOpts: {}, framework: null },
  vocabularies: [], terms: [], filters: { summary: [] },
  searchLog: [{ at: "2026-07-01T00:00:00.000Z", source: "pubmed", query: '"asthma"[tiab]', total: 100 }],
  seedRecords: [], counts: {},
};

test("receipt fingerprints the strategy and carries the observed total", async () => {
  const r = payload(await call("reviewseed_receipt", { protocol: RECEIPT_PROTOCOL }));
  assert.equal(r.schema, "reviewseed.receipt/1");
  assert.match(r.fingerprint, /^[0-9a-f]{8}$/);
  assert.equal(r.total, 100);
  assert.equal(r.searchedAt, "2026-07-01T00:00:00.000Z");
});

test("receipt fingerprint ignores when it was rendered, so the same strategy matches later", async () => {
  const a = payload(await call("reviewseed_receipt", { protocol: RECEIPT_PROTOCOL }));
  const b = payload(await call("reviewseed_receipt", {
    protocol: { ...RECEIPT_PROTOCOL, generatedAt: "2027-01-01T00:00:00.000Z" },
    run: { total: 4321, sampledIds: ["7"] },
  }));
  assert.equal(a.fingerprint, b.fingerprint);
});

test("receipt diff reports the delta when the strategy is unchanged", async () => {
  const before = payload(await call("reviewseed_receipt", { protocol: RECEIPT_PROTOCOL, run: { total: 100, sampledIds: ["1", "2"] } }));
  const after = payload(await call("reviewseed_receipt", { protocol: RECEIPT_PROTOCOL, run: { total: 118, sampledIds: ["9", "1"] } }));
  const d = payload(await call("reviewseed_receipt", { diff: { before, after } }));
  assert.equal(d.comparable, true);
  assert.equal(d.totalDelta, 18);
  assert.deepEqual(d.newIds, ["9"]);
  assert.deepEqual(d.goneIds, ["2"]);
  assert.match(d.interpretation, /18 more records/);
});

test("REGRESSION: a diff across two DIFFERENT strategies refuses to read as drift", async () => {
  const before = payload(await call("reviewseed_receipt", { protocol: RECEIPT_PROTOCOL, run: { total: 100, sampledIds: ["1"] } }));
  const after = payload(await call("reviewseed_receipt", {
    protocol: { ...RECEIPT_PROTOCOL, query: { ...RECEIPT_PROTOCOL.query, string: '"asthma"[tiab] OR "wheeze"[tiab]' } },
    run: { total: 900, sampledIds: ["9"] },
  }));
  const d = payload(await call("reviewseed_receipt", { diff: { before, after } }));
  assert.equal(d.comparable, false, "different queries are not comparable");
  assert.deepEqual(d.changed, ["query"]);
  assert.match(d.interpretation, /says nothing about the literature/);
  assert.deepEqual(d.newIds, [], "id movement between different searches must not be reported");
});

test("receipt requires either a protocol or a diff", async () => {
  const r = payload(await call("reviewseed_receipt", {}));
  assert.match(r.error, /Pass either/);
});

// ── Methodological filters ──────────────────────────────────────────────────

test("hedges lists a source's filters, each with provenance and the caveat", async () => {
  const r = payload(await call("reviewseed_hedges", { source: "eric" }));
  assert.ok(r.hedges.length > 0);
  assert.ok(r.hedges.every((h: any) => h.source === "eric"));
  assert.ok(r.hedges.every((h: any) => h.publisher && h.citation && h.tradeoff));
  assert.match(r.caveat, /transcription/i);
});

test("hedges attaches a filter with the query parenthesised", async () => {
  const r = payload(await call("reviewseed_hedges", {
    apply: { hedgeId: "pubmed-systematic-reviews", query: "asthma OR wheeze" },
  }));
  assert.equal(r.query, "(asthma OR wheeze) AND (systematic review[pt])");
  assert.match(r.caveat, /current published version/i);
});

test("hedges warns explicitly when a filter is not validated", async () => {
  const r = payload(await call("reviewseed_hedges", {
    apply: { hedgeId: "pubmed-observational-designs", query: "asthma" },
  }));
  assert.match(r.warning, /NOT validated/);
  assert.equal(r.hedge.validated, false);
});

test("hedges adds no warning for a validated filter", async () => {
  const r = payload(await call("reviewseed_hedges", {
    apply: { hedgeId: "pubmed-rct-cochrane-sensitivity", query: "asthma" },
  }));
  assert.equal(r.warning, undefined);
  assert.equal(r.hedge.publisher, "Cochrane");
});

test("an unknown filter id is refused, pointing at the catalogue", async () => {
  // This server reports tool-level failures as an `error` field in the payload
  // rather than a protocol-level isError, so the model always gets readable text.
  const r = payload(await call("reviewseed_hedges", { apply: { hedgeId: "nope", query: "asthma" } }));
  assert.match(r.error, /Unknown filter "nope"/);
  assert.match(r.error, /list the catalogue/, "the refusal must say how to recover");
  assert.equal(r.query, undefined, "no query is returned for an unknown filter");
});

// ── Search lint ─────────────────────────────────────────────────────────────

test("lint_query is clean on a well-formed string and still reports what it can't check", async () => {
  const r = payload(await call("reviewseed_lint_query", {
    source: "pubmed", query: '"asthma"[tiab] AND "Asthma"[MeSH Terms]',
  }));
  assert.equal(r.clean, true);
  assert.deepEqual(r.findings, []);
  assert.ok(r.notChecked.length >= 3, "a clean lint must still say what it did not assess");
});

test("lint_query flags what breaks a search, ordered errors first", async () => {
  const r = payload(await call("reviewseed_lint_query", {
    source: "pubmed", query: '("heart attack*"[tiab] and "quality of life"[tiab]',
  }));
  assert.equal(r.findings[0].severity, "error");
  assert.equal(r.findings[0].rule, "unbalanced-parentheses");
  const rules = r.findings.map((f: any) => f.rule);
  assert.ok(rules.includes("lowercase-operator"));
  assert.ok(rules.includes("truncation-in-phrase"));
  assert.equal(r.counts.error, 1);
});

test("lint_query maps every finding onto a PRESS domain, all six present", async () => {
  const r = payload(await call("reviewseed_lint_query", { source: "pubmed", query: "x" }));
  assert.deepEqual(r.byDomain.map((d: any) => d.domain),
    ["translation", "operators", "subject-headings", "text-word", "syntax", "limits"]);
});

test("lint_query's term-level checks need the pool, and stay source-aware", async () => {
  const pool = { keywords: ["MI"], mesh: [], eric: [], queries: [], ericQueries: [], ctQueries: [] };
  const trials = payload(await call("reviewseed_lint_query", {
    source: "trials", query: "x", pool, kwFields: { MI: "ab" },
  }));
  assert.ok(trials.findings.some((f: any) => f.rule === "field-tag-noop"),
    "ClinicalTrials.gov has no abstract field, so the ab tag does nothing there");
  const pubmed = payload(await call("reviewseed_lint_query", {
    source: "pubmed", query: "x", pool, kwFields: { MI: "ab" },
  }));
  assert.ok(!pubmed.findings.some((f: any) => f.rule === "field-tag-noop"),
    "on PubMed the ab tag is not a no-op: it is emitted as tiab");
  assert.ok(pubmed.findings.some((f: any) => f.rule === "field-tag-widened"),
    "PubMed has no abstract-only field (it reads [ab] as All Fields), so the widening to tiab is reported");
});

// ── Evidence gap map ────────────────────────────────────────────────────────

test("evidence_map queries only the upper triangle and reports the zeros", async () => {
  // A pair whose count is 0 is the whole point of the report.
  let call_n = 0;
  mock = installMockFetch([
    { match: "esearch.fcgi", body: esearchJson([], 0) },
    { match: "efetch.fcgi", body: efetchXml([]) },
  ]);
  const r = payload(await call("reviewseed_evidence_map", {
    source: "pubmed",
    concepts: [{ label: "a", kind: "keyword" }, { label: "b", kind: "keyword" }, { label: "C", kind: "vocab" }],
  }));
  // 3 concepts -> 6 unique cells (3 diagonal + 3 pairs), never 9.
  assert.equal(r.searchesRun, 6, "the symmetric half must not be queried twice");
  assert.equal(mock.callsMatching("esearch.fcgi").length, 6);
  assert.equal(r.zeros.length, 3, "all three pairs are empty in this stub");
  assert.match(r.note, /either a genuine gap|vocabulary mismatch/);
});

test("evidence_map fills both halves of the grid from one query per pair", async () => {
  mock = installMockFetch([
    { match: "esearch.fcgi", body: esearchJson(["1"], 12) },
    { match: "efetch.fcgi", body: efetchXml([{ pmid: "1" }]) },
  ]);
  const r = payload(await call("reviewseed_evidence_map", {
    source: "pubmed",
    concepts: [{ label: "a", kind: "keyword" }, { label: "b", kind: "keyword" }],
  }));
  assert.equal(r.cells["0:1"], 12);
  assert.equal(r.cells["1:0"], 12, "the grid is symmetric and both halves must be populated");
  assert.equal(r.max, 12);
  assert.deepEqual(r.zeros, [], "nothing is empty when every count is 12");
});

test("evidence_map refuses fewer than two concepts — a gap map needs pairs", async () => {
  // Schema violations come back as an error RESULT, not a thrown exception.
  const res: any = await call("reviewseed_evidence_map", {
    source: "pubmed", concepts: [{ label: "a", kind: "keyword" }],
  });
  assert.ok(res.isError, "a single concept has no pair to intersect and must be rejected");
  assert.match(JSON.stringify(res.content), /concepts|at least 2|too_small/i);
});

// ── Recall validation ───────────────────────────────────────────────────────

test("validate_recall reports which seeds the query finds and which it misses", async () => {
  // The mocked esearch returns only 111, so 222 is a genuine miss.
  mock = installMockFetch([
    { match: "esearch.fcgi", body: esearchJson(["111"]) },
    { match: "efetch.fcgi", body: efetchXml([{ pmid: "111", title: "Found" }]) },
  ]);
  const r = payload(await call("reviewseed_validate_recall", {
    source: "pubmed", query: '"gabapentin"[tiab]', seedIds: ["111", "222"],
  }));
  assert.deepEqual(r.retrieved, ["111"]);
  assert.deepEqual(r.missed, ["222"]);
  assert.equal(r.recall, 0.5);
  assert.match(r.interpretation, /NOT retrieved/);
});

test("validate_recall restricts by id rather than one search per seed", async () => {
  mock = installMockFetch([
    { match: "esearch.fcgi", body: esearchJson(["111", "222"]) },
    { match: "efetch.fcgi", body: efetchXml([{ pmid: "111" }, { pmid: "222" }]) },
  ]);
  const r = payload(await call("reviewseed_validate_recall", {
    source: "pubmed", query: "asthma", seedIds: ["111", "222"],
  }));
  assert.equal(r.recall, 1);
  assert.match(r.interpretation, /floor, not proof/);
  const searches = mock.callsMatching("esearch.fcgi");
  assert.equal(searches.length, 1, "two seeds must cost one search, not two");
  assert.match(decodeURIComponent(searches[0].url), /111\[uid\] OR 222\[uid\]/);
});

// Each source sends at most as many records as the request asks for, and says
// how many matched. ClinicalTrials.gov was asked for 10 whatever the number of
// seeds, so with 15 seeds that all matched, 5 were reported as missed.
const SEEDS = Array.from({ length: 50 }, (_, i) => i + 1);
const upTo = <T,>(all: T[], url: string, param: string) => all.slice(0, Number(url.match(new RegExp(`[?&]${param}=(\\d+)`))![1]));
const SEEDED: Record<string, { id: (n: number) => string; routes: (matching: number[]) => MockRoute[] }> = {
  pubmed: { id: n => String(30000000 + n), routes: ns => [
    { match: "esearch.fcgi", reply: url => esearchJson(upTo(ns.map(n => String(30000000 + n)), url, "retmax"), ns.length) },
    { match: "efetch.fcgi", body: efetchXml(ns.map(n => ({ pmid: String(30000000 + n) }))) },
  ] },
  pmc: { id: n => `PMC${n}`, routes: ns => [
    { match: "esearch.fcgi", reply: url => esearchJson(upTo(ns.map(String), url, "retmax"), ns.length) },
    { match: "esummary.fcgi", body: pmcSummaryJson(ns.map(n => ({ uid: String(n) }))) },
    { match: "efetch.fcgi", body: pmcJatsXml(ns.map(n => ({ uid: String(n) }))) },
  ] },
  eric: { id: n => `EJ${n}`, routes: ns => [
    { match: "api.ies.ed.gov", reply: url => ericJson(upTo(ns.map(n => ({ id: `EJ${n}`, title: "T" })), url, "rows"), ns.length) },
  ] },
  trials: { id: n => `NCT${10000000 + n}`, routes: ns => [
    { match: "clinicaltrials.gov", reply: url => ctJson(upTo(ns.map(n => ({ nctId: `NCT${10000000 + n}` })), url, "pageSize"), ns.length) },
  ] },
};
for (const [source, { id, routes }] of Object.entries(SEEDED)) {
  for (const count of [11, 50]) {
    test(`validate_recall on ${source} counts every one of ${count} seeds`, async () => {
      const seeds = SEEDS.slice(0, count);
      mock = installMockFetch(routes(seeds));
      const all = payload(await call("reviewseed_validate_recall", { source, query: "x", seedIds: seeds.map(id) }));
      assert.equal(all.recall, 1);
      assert.deepEqual(all.missed, []);
      mock.restore();
      mock = installMockFetch(routes(seeds.slice(0, -1)));
      const allButOne = payload(await call("reviewseed_validate_recall", { source, query: "x", seedIds: seeds.map(id) }));
      assert.deepEqual(allButOne.missed, [id(count)], "a real miss is still named");
    });
  }
}

test("validate_recall's leave-one-out pass counts every seed too", async () => {
  const seeds = SEEDS.slice(0, 15);
  mock = installMockFetch(SEEDED.trials.routes(seeds));
  const r = payload(await call("reviewseed_validate_recall", {
    source: "trials", query: "a OR b", seedIds: seeds.map(SEEDED.trials.id), leaveOneOut: true,
    pool: { keywords: ["a", "b"], mesh: [], eric: [], queries: [], ericQueries: [], ctQueries: [] },
  }));
  assert.equal(r.recall, 1);
  assert.deepEqual(r.criticality.map((c: any) => c.critical), [false, false]);
});

test("validate_recall gives no figure when a source sends fewer records than it counted", async () => {
  mock = installMockFetch([{ match: "api.ies.ed.gov", body: ericJson([{ id: "EJ1", title: "T" }], 3) }]);
  const r = payload(await call("reviewseed_validate_recall", { source: "eric", query: "x", seedIds: ["EJ1", "EJ2", "EJ3"] }));
  assert.match(r.error, /says nothing about the query: ERIC counted 3 matching seed records but sent 1$/);
  assert.equal(r.recall, undefined);
});

test("a trials search honours pageSize, and pages of one size never use another size's token", async () => {
  mock = installMockFetch([{ match: "clinicaltrials.gov", reply: url => {
    const size = Number(url.match(/pageSize=(\d+)/)![1]);
    const page = url.includes("pageToken=") ? 2 : 1;
    const body = JSON.parse(ctJson(Array.from({ length: size }, (_, i) => ({ nctId: `NCT${10000000 + (page - 1) * size + i}` })), 100));
    return JSON.stringify({ ...body, nextPageToken: `after-${page * size}` });
  } }]);
  const search = async (page: number, pageSize: number) =>
    payload(await call("reviewseed_search", { source: "trials", query: "page sizes", page, pageSize, detail: "brief" })).articles.map((a: any) => a.pmid);
  assert.equal((await search(1, 10)).length, 10);
  const second = await search(2, 25);
  assert.equal(second.length, 25);
  assert.equal(second[0], "NCT10000025");
  assert.ok(mock.calls.at(-1)!.url.includes("pageToken=after-25"), "the token must come from a page of 25");
});

test("a trials page past the end is not the first page over again", async () => {
  mock = installMockFetch([{ match: "clinicaltrials.gov", body: ctJson([{ nctId: "NCT00000001" }]) }]);
  const r = payload(await call("reviewseed_search", { source: "trials", query: "only one page", page: 2 }));
  assert.deepEqual(r.articles, []);
  assert.equal(r.error, "No further pages");
});

test("validate_recall's leave-one-out pass separates load-bearing terms from prunable ones", async () => {
  // Every restricted search returns both seeds, so no term is load-bearing —
  // which is exactly the "prunable" signal.
  mock = installMockFetch([
    { match: "esearch.fcgi", body: esearchJson(["111", "222"]) },
    { match: "efetch.fcgi", body: efetchXml([{ pmid: "111" }, { pmid: "222" }]) },
  ]);
  const r = payload(await call("reviewseed_validate_recall", {
    source: "pubmed", query: '"a"[tiab] OR "b"[tiab]', seedIds: ["111", "222"],
    pool: { keywords: ["a", "b"], mesh: [], eric: [], queries: [], ericQueries: [], ctQueries: [] },
    leaveOneOut: true,
  }));
  assert.equal(r.criticality.length, 2);
  assert.deepEqual(r.prunable.sort(), ["a", "b"]);
  assert.equal(r.searchesRun, 3, "one baseline plus one per term");
  for (const c of r.criticality) assert.match(c.note, /Prunable/);
});

test("validate_recall reports a term as critical when dropping it loses a seed", async () => {
  // Baseline finds both; every leave-one-out search finds only 111. The pool has
  // two terms, so dropping either still leaves a runnable query.
  mock = installMockFetch([
    { match: "esearch.fcgi", sequence: [
      { body: esearchJson(["111", "222"]) },
      { body: esearchJson(["111"]) },
    ] },
    { match: "efetch.fcgi", sequence: [
      { body: efetchXml([{ pmid: "111" }, { pmid: "222" }]) },
      { body: efetchXml([{ pmid: "111" }]) },
    ] },
  ]);
  const r = payload(await call("reviewseed_validate_recall", {
    source: "pubmed", query: '"a"[tiab] OR "b"[tiab]', seedIds: ["111", "222"],
    pool: { keywords: ["a", "b"], mesh: [], eric: [], queries: [], ericQueries: [], ctQueries: [] },
    leaveOneOut: true,
  }));
  assert.equal(r.criticality[0].critical, true);
  assert.deepEqual(r.criticality[0].seedsLostWithoutIt, ["222"]);
  assert.deepEqual(r.prunable, []);
  assert.match(r.criticality[0].note, /load-bearing/);
});

test("validate_recall calls a sole term untestable rather than pretending it's critical", async () => {
  // Dropping the only term leaves an empty query: "everything is lost" would be
  // true and meaningless, so it must not read as criticality.
  mock = installMockFetch([
    { match: "esearch.fcgi", body: esearchJson(["111"]) },
    { match: "efetch.fcgi", body: efetchXml([{ pmid: "111" }]) },
  ]);
  const r = payload(await call("reviewseed_validate_recall", {
    source: "pubmed", query: '"a"[tiab]', seedIds: ["111"],
    pool: { keywords: ["a"], mesh: [], eric: [], queries: [], ericQueries: [], ctQueries: [] },
    leaveOneOut: true,
  }));
  assert.equal(r.criticality[0].critical, null, "neither critical nor prunable");
  assert.equal(r.criticality[0].emptyWithoutIt, true);
  assert.deepEqual(r.criticality[0].seedsLostWithoutIt, []);
  assert.deepEqual(r.prunable, [], "an untestable term is not prunable");
  assert.deepEqual(r.untestable, ["a"]);
  assert.equal(r.searchesRun, 1, "no search is wasted on an empty variant");
});

// ── Concept structure survives the tools that rebuild a query ───────────────
const FW_POOL = { keywords: ["teen", "mindfulness"], mesh: ["Adolescent", "Anxiety"], eric: [], queries: [], ericQueries: [], ctQueries: [] };
const FW_SPEC = { key: "PICO", buckets: { P: ["teen", "Adolescent"], I: ["mindfulness"], O: ["Anxiety"] } };
const FW_QUERY = '("teen"[tiab] OR "Adolescent"[MeSH Terms])\nAND "mindfulness"[tiab]\nAND "Anxiety"[MeSH Terms]';

test("validate_recall with a framework never calls a concept's only term prunable", async () => {
  // Every search returns both seeds. For teen/Adolescent that means prunable.
  // For mindfulness and Anxiety — each the only term of its concept — removal
  // drops the concept and BROADENS the search, so "no seed lost" proves nothing.
  mock = installMockFetch([
    { match: "esearch.fcgi", body: esearchJson(["111", "222"]) },
    { match: "efetch.fcgi", body: efetchXml([{ pmid: "111" }, { pmid: "222" }]) },
  ]);
  const r = payload(await call("reviewseed_validate_recall", {
    source: "pubmed", query: FW_QUERY, seedIds: ["111", "222"],
    pool: FW_POOL, framework: FW_SPEC, leaveOneOut: true,
  }));
  assert.deepEqual(r.prunable.sort(), ["Adolescent", "teen"]);
  assert.deepEqual(r.untestable.sort(), ["Anxiety", "mindfulness"]);
  const sole = r.criticality.find((c: any) => c.term === "mindfulness");
  assert.equal(sole.critical, null);
  assert.equal(sole.soleInConcept, "Intervention");
  assert.match(sole.note, /removes the whole concept/);
  assert.equal(r.leaveOneOutBaseline, undefined, "query matches the framework rebuild, so no separate baseline");
  assert.equal(r.searchesRun, 3, "one baseline plus the two testable terms");
});

test("validate_recall says so when the pool does not rebuild to the query it was given", async () => {
  mock = installMockFetch([
    { match: "esearch.fcgi", body: esearchJson(["111"]) },
    { match: "efetch.fcgi", body: efetchXml([{ pmid: "111" }]) },
  ]);
  // A multi-concept query, but no framework: the flat pool rebuilds to one big OR.
  const r = payload(await call("reviewseed_validate_recall", {
    source: "pubmed", query: FW_QUERY, seedIds: ["111"], pool: FW_POOL, leaveOneOut: true,
  }));
  assert.match(r.leaveOneOutBaseline.query, /^\("teen"\[tiab\] OR "mindfulness"\[tiab\]\) OR /);
  assert.match(r.leaveOneOutBaseline.note, /pass `framework`/);
});

test("compare_queries' ladder keeps the framework, and flags a rung that lost a concept", async () => {
  mock = installMockFetch([
    { match: "esearch.fcgi", body: esearchJson(["111"]) },
    { match: "efetch.fcgi", body: efetchXml([{ pmid: "111" }]) },
  ]);
  const r = payload(await call("reviewseed_compare_queries", {
    source: "pubmed", autoFrom: { pool: FW_POOL, framework: FW_SPEC },
  }));
  assert.equal(r.comparison[0].query, FW_QUERY);
  const vocabOnly = r.comparison.find((c: any) => c.label === "Subject headings only");
  assert.equal(vocabOnly.query, '"Adolescent"[MeSH Terms]\nAND "Anxiety"[MeSH Terms]');
  assert.match(vocabOnly.caution, /Intervention has no terms of this kind/);
  assert.equal(r.comparison[0].caution, undefined);
  assert.ok(r.skipped.some((x: any) => x.key === "keywords-and" && /framework/.test(x.reason)));
});

test("translate_query with a framework ANDs the concepts instead of OR'ing the whole pool", async () => {
  const r = payload(await call("reviewseed_translate_query", { pool: FW_POOL, framework: FW_SPEC, platforms: ["ovid"] }));
  assert.equal(r.platforms[0].query, '("teen".ti,ab. OR exp Adolescent/) AND "mindfulness".ti,ab. AND exp Anxiety/');
});

// ── Translate query (headless, emit-only) ───────────────────────────────────

test("translate_query emits every platform's syntax with no network", async () => {
  const r = payload(await call("reviewseed_translate_query", {
    pool: { keywords: ["heart attack"], mesh: ["Myocardial Infarction"], eric: [], queries: [], ericQueries: [], ctQueries: [] },
  }));
  const by = Object.fromEntries(r.platforms.map((p: any) => [p.key, p.query]));
  assert.equal(by.ovid, '"heart attack".ti,ab. OR exp Myocardial Infarction/');
  assert.equal(by.embase, "'heart attack':ti,ab OR 'Myocardial Infarction'/exp");
  assert.equal(by.cochrane, '"heart attack":ti,ab OR [mh "Myocardial Infarction"]');
});

test("translate_query always carries the untested caveat — the strings cannot be verified here", async () => {
  const r = payload(await call("reviewseed_translate_query", {
    pool: { keywords: ["asthma"], mesh: [], eric: [], queries: [], ericQueries: [], ctQueries: [] },
  }));
  assert.match(r.caveat, /UNTESTED/);
  assert.match(r.caveat, /verify the result count/);
});

test("translate_query can be narrowed to specific platforms", async () => {
  const r = payload(await call("reviewseed_translate_query", {
    pool: { keywords: ["asthma"], mesh: [], eric: [], queries: [], ericQueries: [], ctQueries: [] },
    platforms: ["scopus", "wos"],
  }));
  assert.deepEqual(r.platforms.map((p: any) => p.key), ["scopus", "wos"]);
});

test("translate_query reports pooled snippets as untranslated instead of rewriting them", async () => {
  const r = payload(await call("reviewseed_translate_query", {
    pool: { keywords: [], mesh: [], eric: [], queries: ['("Asthma"[MeSH Terms])'], ericQueries: [], ctQueries: [] },
  }));
  assert.deepEqual(r.untranslated, ['("Asthma"[MeSH Terms])']);
});

// ── Compare queries ─────────────────────────────────────────────────────────

test("compare_queries reports per-variant totals and sample-unique ids", async () => {
  mock = installMockFetch([
    { match: "esearch.fcgi", sequence: [esearchJson(["1", "2"], 100), esearchJson(["2", "3"], 500)].map(body => ({ body })) },
    { match: "efetch.fcgi", sequence: [
      { body: efetchXml([{ pmid: "1" }, { pmid: "2" }]) },
      { body: efetchXml([{ pmid: "2" }, { pmid: "3" }]) },
    ] },
  ]);
  const r = payload(await call("reviewseed_compare_queries", {
    source: "pubmed",
    queries: [{ label: "tight", query: "a" }, { label: "broad", query: "b" }],
  }));
  assert.equal(r.comparison[0].total, 100);
  assert.equal(r.comparison[1].total, 500);
  assert.deepEqual(r.comparison[0].uniqueToThisVariant, ["1"], "id 2 is shared, so only 1 is unique");
  assert.deepEqual(r.comparison[1].uniqueToThisVariant, ["3"]);
});

test("REGRESSION: one failing variant does not blank out the others", async () => {
  mock = installMockFetch([
    { match: "esearch.fcgi", sequence: [
      { body: esearchJson(["1"], 10) },
      { status: 500, body: "" },
      { status: 500, body: "" },
    ] },
    { match: "efetch.fcgi", body: efetchXml([{ pmid: "1", title: "Survivor" }]) },
  ]);
  const r = payload(await call("reviewseed_compare_queries", {
    source: "pubmed",
    queries: [{ label: "ok", query: "a" }, { label: "doomed", query: "b" }],
  }));
  assert.equal(r.comparison[0].total, 10, "the healthy variant must still report data");
  assert.ok(r.comparison[1].error, "the failing variant should carry an error");
  assert.equal(r.comparison.length, 2);
});

test("REGRESSION: variants run sequentially, not concurrently", async () => {
  const startedAt: number[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: any) => {
    const url = String(input);
    if (url.includes("esearch.fcgi")) {
      startedAt.push(Date.now());
      await new Promise(r => setTimeout(r, 25)); // simulate upstream latency
      return new Response(esearchJson([]), { status: 200 });
    }
    return new Response("", { status: 200 });
  }) as typeof fetch;
  try {
    await call("reviewseed_compare_queries", {
      source: "pubmed",
      queries: [{ label: "a", query: "a" }, { label: "b", query: "b" }, { label: "c", query: "c" }],
    });
    assert.equal(startedAt.length, 3);
    // Concurrent dispatch would start all three within a few ms of each other.
    for (let i = 1; i < startedAt.length; i++) {
      assert.ok(
        startedAt[i] - startedAt[i - 1] >= 20,
        `variant ${i} started ${startedAt[i] - startedAt[i - 1]}ms after the previous — looks concurrent`,
      );
    }
  } finally {
    globalThis.fetch = original;
  }
});

// ── Vocabulary ──────────────────────────────────────────────────────────────

test("vocab_search over the ERIC thesaurus needs no network and reports the USE cross-reference", async () => {
  const r = payload(await call("reviewseed_vocab_search", { vocab: "eric", query: "gifted students" }));
  const hit = r.rows.find((x: any) => x.label === "Academically Gifted");
  assert.ok(hit);
  assert.equal(hit.via, "Gifted Students");
});

test("vocab_details returns ERIC Use-For synonyms and hierarchy", async () => {
  const r = payload(await call("reviewseed_vocab_details", { vocab: "eric", label: "Academically Gifted" }));
  assert.ok(r.terms.includes("Gifted Students"));
  assert.ok(r.bt.includes("Gifted"));
});

test("mesh vocab_search resolves an entry term to its descriptor via SPARQL", async () => {
  mock = installMockFetch([
    { match: "/mesh/lookup/descriptor", body: "[]" },
    { match: "/mesh/lookup/term", body: JSON.stringify([{ resource: "http://id.nlm.nih.gov/mesh/T012345", label: "Heart Attack" }]) },
    { match: "/mesh/sparql", body: JSON.stringify({ results: { bindings: [
      { t: { value: "http://id.nlm.nih.gov/mesh/T012345" }, d: { value: "http://id.nlm.nih.gov/mesh/D009203" }, dl: { value: "Myocardial Infarction" } },
    ] } }) },
  ]);
  const r = payload(await call("reviewseed_vocab_search", { vocab: "mesh", query: "heart attack" }));
  assert.equal(r.rows[0].label, "Myocardial Infarction");
  assert.equal(r.rows[0].via, "Heart Attack");
  assert.equal(r.rows[0].id, "D009203");
});

// ── Author search ───────────────────────────────────────────────────────────

test("author_search looks for a group in the corporate author field, where PubMed and PMC hold it", async () => {
  mock = installMockFetch([{ match: "esearch.fcgi", body: esearchJson([]) }]);
  for (const source of ["pubmed", "pmc"]) {
    await call("reviewseed_author_search", { source, name: "HOPE Consortium" });
    assert.ok(decodeURIComponent(mock.calls[mock.calls.length - 1].url).includes('"HOPE Consortium"[cn]'), source);
  }
});

test("author_search uses each source's own author syntax", async () => {
  mock = installMockFetch([
    { match: "esearch.fcgi", body: esearchJson([]) },
    { match: "api.ies.ed.gov", body: ericJson([]) },
    { match: "clinicaltrials.gov", body: ctJson([]) },
  ]);
  await call("reviewseed_author_search", { source: "pubmed", name: "Hazan C" });
  assert.ok(decodeURIComponent(mock.callsMatching("esearch.fcgi")[0].url).includes('"Hazan C"[au]'));

  await call("reviewseed_author_search", { source: "eric", name: "Smith J" });
  assert.ok(decodeURIComponent(mock.callsMatching("api.ies.ed.gov")[0].url).includes('author:"Smith J"'));

  await call("reviewseed_author_search", { source: "trials", name: "Doe J" });
  assert.ok(decodeURIComponent(mock.callsMatching("clinicaltrials.gov")[0].url).includes('AREA[OverallOfficialName]"Doe J"'));
});

// ── Snowballing ─────────────────────────────────────────────────────────────

const oaWork = (w: string, pmid: string, cited = 0, extra: Record<string, unknown> = {}) =>
  ({ id: `https://openalex.org/${w}`, ids: { pmid: `https://pubmed.ncbi.nlm.nih.gov/${pmid}` }, cited_by_count: cited, ...extra });
const oaList = (works: unknown[], count = works.length) => JSON.stringify({ meta: { count }, results: works });

// Two seeds. Seed 1 cites 201 (in PubMed) and one work with no PMID; seed 2
// cites 201 and seed 1. 301 cites both seeds; 302 cites seed 2 only.
const SNOWBALL_ROUTES = () => [
  { match: "filter=pmid:", body: oaList([
    oaWork("W1", "101", 40, { title: "First seed", publication_year: 2015, referenced_works: ["https://openalex.org/W201", "https://openalex.org/W999"] }),
    oaWork("W2", "102", 12, { title: "Second seed", publication_year: 2019, referenced_works: ["https://openalex.org/W201", "https://openalex.org/W1"] }),
  ]) },
  { match: "filter=cited_by:", body: oaList([oaWork("W201", "201", 500), oaWork("W1", "101", 40)]) },
  { match: "filter=cites:W1,", body: oaList([oaWork("W301", "301", 9), oaWork("W2", "102", 12)], 350) },
  { match: "filter=cites:W2,", body: oaList([oaWork("W301", "301", 9), oaWork("W302", "302", 70)]) },
  { match: "efetch.fcgi", body: efetchXml([
    { pmid: "201", title: "Cited by both", mesh: ["Asthma"], year: "2010" },
    { pmid: "301", title: "Cites both", mesh: ["Child"] },
    { pmid: "302", title: "Cites the second" },
  ]) },
];

test("snowball ranks candidates by the seeds they link to and returns them as PubMed records", async () => {
  mock = installMockFetch(SNOWBALL_ROUTES());
  const r = payload(await call("reviewseed_snowball", { pmids: ["101", "102"] }));
  // 201 and 301 are each linked to both seeds; 201 is the more cited. 302 has one seed.
  assert.deepEqual(r.articles.map((a: any) => a.pmid), ["201", "301", "302"]);
  assert.deepEqual(r.articles[0].mesh, ["Asthma"]);
  assert.equal(r.total, 3);
  assert.equal(r.snowball.links["201"].text, "cited by seeds 1 and 2");
  assert.equal(r.snowball.links["301"].text, "cites seeds 1 and 2");
  assert.equal(r.snowball.links["302"].text, "cites seed 2");
  assert.deepEqual(r.snowball.bySeeds, [{ seeds: 2, records: 2 }, { seeds: 1, records: 1 }]);
  assert.match(r.snowball.summary, /^Snowballing from 2 seeds found 3 records in PubMed\.$/);
  assert.match(r.snowball.reference, /^Priem, J\., Piwowar, H\., & Orr, R\. \(2022\)\. OpenAlex: .*arxiv\.org\/abs\/2205\.01833$/);
});

test("snowball leaves the seeds out of the candidates, counts works with no PubMed record, and says when a seed was cut", async () => {
  mock = installMockFetch(SNOWBALL_ROUTES());
  const r = payload(await call("reviewseed_snowball", { pmids: ["101", "102"], citationsPerSeed: 200 }));
  assert.ok(!r.articles.some((a: any) => a.pmid === "101" || a.pmid === "102"), "a seed that cites a seed is not a candidate");
  assert.equal(r.snowball.seeds[0].cut, true, "seed 1 has 350 citing records and 200 were read");
  assert.equal(r.snowball.seeds[1].cut, false);
  assert.match(r.snowball.methods, /1 further cited work has no PubMed record/);
  assert.match(r.snowball.methods, /for 1 seed with more than 200 such works, only the 200 most cited were taken/);
  // Retracted works are asked for on every OpenAlex request
  assert.ok(mock.callsMatching("api.openalex.org").every(c => c.url.includes("include_pulled=true")));
  // The two counts that are easy to confuse are named for what they count
  assert.equal(r.snowball.citedNotInPubmed, 1, "W999 is cited by seed 1 and has no PubMed record");
  assert.equal(r.snowball.notReturnedByPubmed, 0);
  assert.deepEqual(r.snowball.notes, ["Seed 1 has 350 citing records in PubMed; only the 200 most cited were read. Pass a higher citationsPerSeed (up to 1,000) to read more."]);
  // A short page ends a list even when the count promises more
  assert.equal(mock.callsMatching("filter=cites:W1,").length, 1);
  assert.equal(mock.callsMatching("api.openalex.org").length, 4);
});

test("snowball reads up to 1,000 citing records a seed by default, and marks a record dated after a seed that cites it", async () => {
  // 201 is cited by both seeds (2015 and 2019) but PubMed dates it 2025: a later version
  const routes = SNOWBALL_ROUTES().filter(r => r.match !== "efetch.fcgi");
  mock = installMockFetch([...routes, { match: "efetch.fcgi", body: efetchXml([
    { pmid: "201", title: "Cited by both", year: "2025" },
    { pmid: "301", title: "Cites both", year: "2025" },
    { pmid: "302", title: "Cites the second", year: "2021" },
  ]) }]);
  const r = payload(await call("reviewseed_snowball", { pmids: ["101", "102"] }));
  assert.equal(r.snowball.citationsPerSeed, 1000);
  assert.equal(r.snowball.seeds[0].cut, false, "350 citing records are within the default");
  assert.deepEqual(r.snowball.links["201"].laterThanSeeds, [1, 2]);
  assert.match(r.snowball.links["201"].note, /^Dated 2025 in PubMed, after seeds 1 and 2, which cite it\./);
  assert.equal(r.snowball.links["301"].note, undefined, "a citing record is meant to be later");
  assert.deepEqual(r.snowball.notes, ["1 record returned is dated in PubMed after a seed listed as citing it: probably later versions of the works cited. See `note` in snowball.links."]);
});

test("snowball: backward only reads no citing lists; minSeeds and limit narrow what comes back", async () => {
  mock = installMockFetch(SNOWBALL_ROUTES());
  const back = payload(await call("reviewseed_snowball", { pmids: ["101", "102"], direction: "backward" }));
  assert.deepEqual(back.articles.map((a: any) => a.pmid), ["201"]);
  assert.equal(mock.callsMatching("filter=cites:").length, 0);
  assert.doesNotMatch(back.snowball.methods, /Forward:/);

  const two = payload(await call("reviewseed_snowball", { pmids: ["101", "102"], minSeeds: 2, limit: 1 }));
  assert.deepEqual(two.articles.map((a: any) => a.pmid), ["201"]);
  assert.equal(two.total, 2);
  assert.equal(two.snowball.kept, 2);
  assert.equal(two.snowball.shown, 1);
});

test("snowball takes a PubMed Central record by PMCID, and never lists it as a candidate under its PMID", async () => {
  const pmcSeed = oaWork("W1", "101", 40, { title: "First seed", publication_year: 2015, referenced_works: ["https://openalex.org/W201"] });
  (pmcSeed.ids as Record<string, string>).pmcid = "https://www.ncbi.nlm.nih.gov/pmc/articles/501";
  mock = installMockFetch([
    { match: "filter=pmcid:", body: oaList([pmcSeed]) },
    ...SNOWBALL_ROUTES(),
  ]);
  const r = payload(await call("reviewseed_snowball", { pmids: ["PMC501", "102"] }));
  assert.equal(decodeURIComponent(mock.callsMatching("filter=pmcid:")[0].url).match(/filter=pmcid:([^&]+)/)?.[1], "PMC501");
  assert.equal(decodeURIComponent(mock.callsMatching("filter=pmid:")[0].url).match(/filter=pmid:([^&]+)/)?.[1], "102", "only the PMID seed is asked for by PMID");
  assert.deepEqual(r.snowball.seeds.map((s: any) => [s.pmid, s.found]), [["PMC501", true], ["102", true]]);
  // Seed 2 cites seed 1, which OpenAlex returns under PMID 101
  assert.ok(!r.articles.some((a: any) => a.pmid === "101"), "the PubMed Central seed is not a candidate under its PMID");
  assert.deepEqual(r.articles.map((a: any) => a.pmid), ["201", "301", "302"]);
  assert.match(r.snowball.methods, /starting from 2 records \(1 from PubMed and 1 from PubMed Central\)\./);
});

test("snowball names a seed OpenAlex does not hold and carries on with the rest", async () => {
  mock = installMockFetch(SNOWBALL_ROUTES());
  const r = payload(await call("reviewseed_snowball", { pmids: ["101", "99999999", "102"] }));
  assert.deepEqual(r.snowball.seedsNotFound, ["99999999"]);
  assert.equal(r.snowball.seeds[1].found, false);
  // Seed numbers follow the order given, so the second real seed is seed 3
  assert.equal(r.snowball.links["302"].text, "cites seed 3");
  assert.match(r.snowball.summary, /1 more could not be found in OpenAlex/);
});

test("snowball reports a clean error when no seed is found, and when OpenAlex's allowance is used up", async () => {
  mock = installMockFetch([{ match: "filter=pmid:", body: oaList([]) }]);
  const none = payload(await call("reviewseed_snowball", { pmids: ["99999999"] }));
  assert.match(none.error, /OpenAlex has no record for this seed/);
  mock.restore();

  mock = installMockFetch([{ match: "api.openalex.org", status: 429, body: "{}" }]);
  const limited = payload(await call("reviewseed_snowball", { pmids: ["101"] }));
  assert.match(limited.error, /OpenAlex is refusing requests/);
  assert.equal(mock.callsMatching("api.openalex.org").length, 2, "one retry, then a clear error");
});

test("snowball tries again after a passing server error from OpenAlex, and says so plainly when it does not pass", async () => {
  // The second seed's citing list answers 504 once, then normally
  const routes = SNOWBALL_ROUTES();
  const citing2 = routes.find(r => r.match === "filter=cites:W2,")!;
  mock = installMockFetch(routes.map(r => r === citing2 ? { match: r.match, sequence: [{ status: 504, body: "" }, { body: r.body }] } : r));
  const ok = payload(await call("reviewseed_snowball", { pmids: ["101", "102"] }));
  assert.deepEqual(ok.articles.map((a: any) => a.pmid), ["201", "301", "302"], "the retry read the list, so nothing is missing");
  assert.equal(mock.callsMatching("filter=cites:W2,").length, 2);
  mock.restore();

  mock = installMockFetch([{ match: "api.openalex.org", status: 503, body: "" }]);
  const down = payload(await call("reviewseed_snowball", { pmids: ["101"] }));
  assert.match(down.error, /OpenAlex is having trouble at the moment \(HTTP 503\).*Try again in a minute\./);
  assert.equal(mock.callsMatching("api.openalex.org").length, 2, "one retry, not more");
});

test("snowball flags a retracted candidate and brief detail drops abstracts", async () => {
  const routes = SNOWBALL_ROUTES();
  routes[4] = { match: "efetch.fcgi", body: efetchXml([{ pmid: "201", title: "Cited by both" }]).replace("<PublicationType>Journal Article</PublicationType>", "<PublicationType>Retracted Publication</PublicationType>") };
  mock = installMockFetch(routes);
  const r = payload(await call("reviewseed_snowball", { pmids: ["101", "102"], detail: "brief" }));
  assert.deepEqual(r.articles[0].flags.map((f: any) => f.label), ["Retracted"]);
  assert.match(r.flaggedSummary, /retracted/i);
  assert.equal(r.articles[0].abstract, "");
  assert.equal(r.snowball.notReturnedByPubmed, 2, "PubMed returned one of the three candidates");
});

// ── PubMed Central ──────────────────────────────────────────────────────────

// One PMC record that is also in PubMed (its abstract and MeSH come from the
// PubMed record) and one PMC holds on its own (read from PMC's XML).
const PMC_ROUTES = () => [
  { match: "esearch.fcgi", body: esearchJson(["9001", "9002"], 57) },
  { match: "esummary.fcgi", body: pmcSummaryJson([
    { uid: "9001", pmid: "111", doi: "10.1000/one", title: "Summary title one" },
    { uid: "9002", title: "A conference abstract", authors: ["Roe R"], year: "2022" },
  ]) },
  { match: "efetch.fcgi?db=pubmed", body: efetchXml([{ pmid: "111", title: "PubMed title one", mesh: ["Asthma"], keywords: ["wheeze"], abstract: "From PubMed." }]) },
  { match: "efetch.fcgi?db=pmc", body: pmcJatsXml([{ uid: "9002", abstract: "From PMC.", keywords: ["poster"] }]) },
];

test("pmc search lists records by PMCID, reading PubMed for the ones PubMed holds", async () => {
  mock = installMockFetch(PMC_ROUTES());
  const r = payload(await call("reviewseed_search", { source: "pmc", query: '"asthma"[body]' }));
  assert.equal(r.total, 57);
  assert.deepEqual(r.articles.map((a: any) => a.pmid), ["PMC9001", "PMC9002"]);

  const [twin, alone] = r.articles;
  assert.equal(twin.src, "pmc");
  assert.equal(twin.pubmedId, "111");
  assert.equal(twin.title, "PubMed title one", "the PubMed record's title wins over the summary's");
  assert.deepEqual(twin.mesh, ["Asthma"]);
  assert.deepEqual(twin.keywords, ["wheeze"]);
  assert.equal(twin.abstract, "From PubMed.");
  assert.equal(twin.url, "https://pmc.ncbi.nlm.nih.gov/articles/PMC9001/");

  assert.equal(alone.pubmedId, undefined, "a record PMC holds on its own has no PMID");
  assert.equal(alone.title, "A conference abstract");
  assert.equal(alone.abstract, "From PMC.");
  assert.deepEqual(alone.keywords, ["poster"]);
  assert.deepEqual(alone.mesh, [], "PMC's own XML carries no MeSH");
  assert.equal(alone.year, "2022");

  // The search goes to the pmc database, and only the lone record costs a PMC fetch
  assert.match(mock.callsMatching("esearch.fcgi")[0].url, /db=pmc/);
  assert.match(mock.callsMatching("efetch.fcgi?db=pubmed")[0].url, /id=111(&|$)/);
  assert.match(mock.callsMatching("efetch.fcgi?db=pmc")[0].url, /id=9002(&|$)/);
});

test("pmc search carries the coverage note and a link to the same search on PMC", async () => {
  mock = installMockFetch(PMC_ROUTES());
  const r = payload(await call("reviewseed_search", { source: "pmc", query: '"asthma"[body]' }));
  assert.match(r.coverageNote, /about 28% of PubMed/);
  assert.match(r.coverageNote, /does not replace one/);
  assert.equal(r.openInPmc, "https://pmc.ncbi.nlm.nih.gov/search/?term=%22asthma%22%5Bbody%5D");

  mock.restore();
  mock = installMockFetch([
    { match: "esearch.fcgi", body: esearchJson(["111"]) },
    { match: "efetch.fcgi", body: efetchXml([{ pmid: "111" }]) },
  ]);
  const pubmed = payload(await call("reviewseed_search", { source: "pubmed", query: "asthma" }));
  assert.equal(pubmed.coverageNote, undefined, "the note belongs to PubMed Central only");
  assert.equal(pubmed.openInPmc, undefined);
});

test("pmc search makes no PMC fetch when every record on the page is in PubMed", async () => {
  mock = installMockFetch([
    { match: "esearch.fcgi", body: esearchJson(["9001"]) },
    { match: "esummary.fcgi", body: pmcSummaryJson([{ uid: "9001", pmid: "111" }]) },
    { match: "efetch.fcgi?db=pubmed", body: efetchXml([{ pmid: "111" }]) },
  ]);
  const r = payload(await call("reviewseed_search", { source: "pmc", query: "x[tiab]" }));
  assert.equal(r.articles.length, 1);
  // OpenAlex's citation counts are tested in citations.test.ts
  assert.equal(mock.calls.filter(c => !c.url.includes("api.openalex.org")).length, 3, "search, summaries, PubMed records");
});

test("pmc search still lists a lone record when PMC's own XML cannot be read", async () => {
  const routes = PMC_ROUTES();
  routes[3] = { match: "efetch.fcgi?db=pmc", sequence: [{ status: 500, body: "" }, { status: 500, body: "" }] } as any;
  mock = installMockFetch(routes);
  const r = payload(await call("reviewseed_search", { source: "pmc", query: "x[tiab]" }));
  assert.equal(r.error, undefined);
  assert.deepEqual(r.articles.map((a: any) => a.pmid), ["PMC9001", "PMC9002"]);
  assert.equal(r.articles[1].abstract, "", "listed from its summary, without an abstract");
});

test("pmc search reports a failed search instead of an empty result", async () => {
  mock = installMockFetch([{ match: "esearch.fcgi", body: esearchErrorJson("Search Backend failed") }]);
  const r = payload(await call("reviewseed_search", { source: "pmc", query: "x[tiab]" }));
  assert.equal(r.error, "Search Backend failed");
  assert.deepEqual(r.articles, []);
});

test("pmc lookup takes PMCIDs exactly and finds PMIDs and DOIs in PMC", async () => {
  mock = installMockFetch([
    // The PMID search finds 9001; the DOI search finds nothing
    { match: "esearch.fcgi", sequence: [{ body: esearchJson(["9001"]) }, { body: esearchJson([]) }] },
    { match: "esummary.fcgi", body: pmcSummaryJson([
      { uid: "9002", title: "Held alone" },
      { uid: "9001", pmid: "11111111", title: "Held with PubMed" },
    ]) },
    { match: "efetch.fcgi?db=pubmed", body: efetchXml([{ pmid: "11111111", title: "Held with PubMed" }]) },
    { match: "efetch.fcgi?db=pmc", body: pmcJatsXml([{ uid: "9002" }]) },
  ]);
  const r = payload(await call("reviewseed_lookup", {
    source: "pmc", text: "PMC9002\nPMID: 11111111\n10.1000/not-in-pmc",
  }));
  assert.deepEqual(r.articles.map((a: any) => a.pmid), ["PMC9002", "PMC9001"]);
  const searches = mock.callsMatching("esearch.fcgi").map(c => decodeURIComponent(c.url));
  assert.equal(searches.length, 2, "one search for the PMIDs and one for the DOIs; the PMCID needs none");
  assert.match(searches[0], /term=11111111\[pmid\]/);
  assert.match(searches[1], /term="10\.1000\/not-in-pmc"\[pid\]/, "a DOI is searched as an article identifier, never as [doi]");
  assert.ok(searches.every(u => /db=pmc/.test(u)));
  assert.deepEqual(r.unmatched, [
    { text: "10.1000/not-in-pmc", reason: "not-found", message: "PubMed Central has no record for 10.1000/not-in-pmc." },
  ], "an article PMC does not hold is reported, not dropped");
  assert.match(r.coverageNote, /about 28% of PubMed/);
});

test("pmc author search and advanced search write PMC's own tags", async () => {
  mock = installMockFetch(PMC_ROUTES());
  await call("reviewseed_author_search", { source: "pmc", name: "Roe R" });
  assert.match(decodeURIComponent(mock.callsMatching("esearch.fcgi")[0].url), /term="Roe R"\[au\]/);
  mock.restore();

  const fields = payload(await call("reviewseed_advanced_search", { source: "pmc" }));
  const tags = fields.fields.map((f: any) => f.tag);
  assert.ok(tags.includes("body") && tags.includes("tiab") && tags.includes("pid"));
  assert.ok(!tags.includes("pt") && !tags.includes("ot"), "tags PMC reads as All Fields are not offered");

  const built = payload(await call("reviewseed_advanced_search", {
    source: "pmc", run: false,
    rows: [{ field: "body", value: "photovoice" }, { field: "dp", value: "2020:2024", op: "AND" }],
  }));
  assert.equal(built.query, '"photovoice"[body] AND 2020:2024[dp]', "a date range goes unquoted: PMC finds nothing for a quoted one");
  assert.equal(built.openInPmc, "https://pmc.ncbi.nlm.nih.gov/search/?term=%22photovoice%22%5Bbody%5D%20AND%202020%3A2024%5Bdp%5D");
});

test("assemble_query for pmc never writes an untagged keyword and honours full text per keyword", async () => {
  const r = payload(await call("reviewseed_assemble_query", {
    source: "pmc",
    pool: { keywords: ["photovoice", "citation searching"], mesh: ["Asthma"], eric: [], queries: [], ericQueries: [], ctQueries: [], pmcQueries: [] },
    kwFields: { "citation searching": "body" },
  }));
  assert.equal(r.query, '("photovoice"[tiab] OR "citation searching"[body]) OR "Asthma"[MeSH Terms]');
  assert.match(r.coverageNote, /about 28% of PubMed/);
});

test("hedges offers no filter for pmc and refuses to attach a PubMed one", async () => {
  const list = payload(await call("reviewseed_hedges", { source: "pmc" }));
  assert.deepEqual(list.hedges, []);
  assert.match(list.note, /No published filter is offered for PubMed Central/);

  const refused = payload(await call("reviewseed_hedges", {
    source: "pmc", apply: { hedgeId: "pubmed-systematic-reviews", query: '"asthma"[tiab]' },
  }));
  assert.match(refused.error, /not applied to a PubMed Central query/);
  assert.equal(refused.query, undefined);
});

test("lint_query warns about a PubMed tag that PMC reads as All Fields", async () => {
  const r = payload(await call("reviewseed_lint_query", { source: "pmc", query: '"asthma"[tiab] AND review[pt]' }));
  const rules = r.findings.map((f: any) => f.rule);
  assert.ok(rules.includes("pmc-field-tag"), `expected pmc-field-tag, got ${rules.join(", ")}`);
});

test("validate_recall on pmc accepts a seed as a PMCID or as a PMID", async () => {
  mock = installMockFetch([
    { match: "esearch.fcgi", body: esearchJson(["9001"]) },
    { match: "esummary.fcgi", body: pmcSummaryJson([{ uid: "9001", pmid: "111" }]) },
    { match: "efetch.fcgi?db=pubmed", body: efetchXml([{ pmid: "111" }]) },
  ]);
  const r = payload(await call("reviewseed_validate_recall", {
    source: "pmc", query: '"asthma"[body]', seedIds: ["pmc9001", "111", "PMC9002"],
  }));
  assert.deepEqual(r.retrieved, ["pmc9001", "111"]);
  assert.deepEqual(r.missed, ["PMC9002"]);
  const search = decodeURIComponent(mock.callsMatching("esearch.fcgi")[0].url);
  assert.match(search, /9001\[uid\] OR 111\[pmid\] OR 9002\[uid\]/, "a PMCID is matched by its number, a PMID by [pmid]");
  assert.match(r.coverageNote, /about 28% of PubMed/);
});

test("compare_queries on pmc runs a full-text rung in place of All Fields", async () => {
  mock = installMockFetch([{ match: "esearch.fcgi", body: esearchJson(["9001"], 10) }, ...PMC_ROUTES().slice(1)]);
  const r = payload(await call("reviewseed_compare_queries", {
    source: "pmc",
    autoFrom: { pool: { keywords: ["a", "b"], mesh: ["C"], eric: [], queries: [], ericQueries: [], ctQueries: [], pmcQueries: [] } },
  }));
  const labels = r.comparison.map((c: any) => c.label);
  assert.ok(labels.includes("Free text broadened to full text"), labels.join(" | "));
  assert.ok(!labels.some((l: string) => /all fields/i.test(l)), "All Fields also searches reference lists in PMC");
  assert.ok(r.skipped.some((s: any) => /reference lists/.test(s.reason)));
  assert.match(r.coverageNote, /about 28% of PubMed/);
});

// ── What full text adds ─────────────────────────────────────────────────────
// Against the fake NCBI, which works out the record sets. The harness keeps
// one server for the whole file, and a comparison is kept by the strings it
// compares, so each test uses its own keywords.
const ftPool = (keywords: string[], mesh: string[] = []) =>
  ({ keywords, mesh, eric: [], queries: [], ericQueries: [], ctQueries: [], pmcQueries: [] });
const FT_RECORDS = [
  { uid: "301", pmid: "3001" }, { uid: "302", pmid: "3002" }, { uid: "303", pmid: "3003" }, { uid: "304" },
];
let fake: FakeNcbi | undefined;
afterEach(() => { fake?.restore(); fake = undefined; });

test("full_text_adds searches keywords in full text in PMC and in title/abstract in PubMed, and lists what PubMed misses", async () => {
  fake = installFakeNcbi({
    pmcQuery: '"photovoice"[body] OR "Asthma"[MeSH Terms]', pmcRecords: FT_RECORDS,
    pubmedQuery: '"photovoice"[tiab] OR "Asthma"[MeSH Terms]', pubmedIds: ["3001", "9999"],
  });
  const r = payload(await call("reviewseed_full_text_adds", { pool: ftPool(["photovoice"], ["Asthma"]) }));
  assert.equal(r.pmcQuery, '"photovoice"[body] OR "Asthma"[MeSH Terms]');
  assert.equal(r.pubmedQuery, '"photovoice"[tiab] OR "Asthma"[MeSH Terms]');
  assert.equal(r.keywordsInFullText, "all");
  assert.deepEqual([r.pmcTotal, r.pubmedTotal, r.overlap, r.added, r.addedInPubmed, r.notInPubmed], [4, 2, 1, 3, 2, 1]);
  assert.equal(r.total, 3, "the list holds the added records");
  assert.deepEqual(r.articles.map((a: any) => a.pmid).sort(), ["PMC302", "PMC303", "PMC304"]);
  assert.match(r.summary, /^Full text adds 3 records: PubMed Central finds 4 for this search, and the PubMed search finds 1 of them\./);
  assert.match(r.methods, /with its keyword searched in the full text of articles/);
  assert.match(r.cautions[0], /passing mention/);
  assert.match(r.coverageNote, /about 28% of PubMed/);
  assert.match(r.openInPmc, /^https:\/\/pmc\.ncbi\.nlm\.nih\.gov\/search\/\?term=/);
});

test("full_text_adds keeps the fields as set when a keyword is already marked full text", async () => {
  fake = installFakeNcbi({
    pmcQuery: '("mindfulness"[tiab] OR "wheeze"[body])', pmcRecords: FT_RECORDS,
    pubmedQuery: '("mindfulness"[tiab] OR "wheeze"[tiab])', pubmedIds: [],
  });
  const r = payload(await call("reviewseed_full_text_adds", { pool: ftPool(["mindfulness", "wheeze"]), kwFields: { wheeze: "body" } }));
  assert.equal(r.keywordsInFullText, "as-set");
  assert.deepEqual(r.fullTextKeywords, ["wheeze"]);
  assert.match(r.methods, /with "wheeze" searched in the full text of articles and the other keywords in title and abstract/);
});

test("full_text_adds pages without running the comparison again", async () => {
  fake = installFakeNcbi({ pmcQuery: '"paging"[body]', pmcRecords: FT_RECORDS, pubmedQuery: '"paging"[tiab]', pubmedIds: [] });
  const first = payload(await call("reviewseed_full_text_adds", { pool: ftPool(["paging"]), pageSize: 2 }));
  const before = fake.terms.length;
  const second = payload(await call("reviewseed_full_text_adds", { pool: ftPool(["paging"]), pageSize: 2, page: 2 }));
  assert.equal(first.articles.length, 2);
  assert.equal(second.articles.length, 2);
  assert.equal(new Set([...first.articles, ...second.articles].map((a: any) => a.pmid)).size, 4);
  assert.deepEqual(fake.terms.slice(before), ["pmc: #" + fake.terms[before].split("#")[1]], "page 2 costs one search of the kept set");
});

test("full_text_adds runs the comparison again when NCBI has let the kept set go", async () => {
  fake = installFakeNcbi({ pmcQuery: '"expiry"[body]', pmcRecords: FT_RECORDS, pubmedQuery: '"expiry"[tiab]', pubmedIds: [] });
  await call("reviewseed_full_text_adds", { pool: ftPool(["expiry"]) });
  fake.expire();
  const r = payload(await call("reviewseed_full_text_adds", { pool: ftPool(["expiry"]), page: 1 }));
  assert.equal(r.articles.length, 4);
  assert.ok(fake.terms.filter(t => t === 'pmc: "expiry"[body]').length === 2, "the PMC search was run afresh");
});

test("full_text_adds in framework mode counts only the keywords placed in buckets, and refuses a search with none", async () => {
  fake = installFakeNcbi({ pmcQuery: '"placed"[body]\nAND "Asthma"[MeSH Terms]', pmcRecords: FT_RECORDS, pubmedQuery: '"placed"[tiab]\nAND "Asthma"[MeSH Terms]', pubmedIds: [] });
  const pool = ftPool(["placed", "unplaced"], ["Asthma"]);
  const r = payload(await call("reviewseed_full_text_adds", { pool, framework: { key: "PICO", buckets: { P: ["placed"], I: ["Asthma"] } } }));
  assert.deepEqual(r.fullTextKeywords, ["placed"]);
  assert.match(r.methods, /with its keyword searched in the full text/);
  const none = payload(await call("reviewseed_full_text_adds", { pool, framework: { key: "PICO", buckets: { P: ["Asthma"] } } }));
  assert.match(none.error, /no keyword/);
});

test("full_text_adds says when the search is too broad to match, and lists only the records not in PubMed", async () => {
  // Tens of thousands of records are needed to reach the link limit for real;
  // tests/unit/full-text-run.test.ts covers that route with a small limit.
  fake = installFakeNcbi({ pmcQuery: '"tiny"[body]', pmcRecords: [], pubmedQuery: '"tiny"[tiab]', pubmedIds: ["1"] });
  const r = payload(await call("reviewseed_full_text_adds", { pool: ftPool(["tiny"]) }));
  assert.equal(r.summary, "PubMed Central finds no records for this search, so there is nothing to add.");
  assert.deepEqual(r.articles, []);
});

// ── Where it matched in one PubMed Central article ──────────────────────────

const PASSAGE_XML = `<pmc-articleset><article><front><article-meta><title-group><article-title>Fathers and the EPDS</article-title></title-group>
<kwd-group><kwd>Paternal depression</kwd></kwd-group></article-meta></front>
<body><sec><title>Methods</title><p>Fathers completed the Edinburgh Postnatal Depression Scale at 8 weeks.</p></sec></body>
<back><ref-list><ref><mixed-citation>Cox JL. Detection of postnatal depression: the Edinburgh Postnatal Depression Scale.</mixed-citation></ref></ref-list></back></article></pmc-articleset>`;

test("pmc_passages reads one article and shows where the query's full-text keywords matched", async () => {
  mock = installMockFetch([{ match: "efetch.fcgi", body: PASSAGE_XML }]);
  const r = payload(await call("reviewseed_pmc_passages", { pmcid: "PMC123", query: '"Edinburgh Postnatal Depression Scale"[body] AND "paternal"[body] AND "fathers"[tiab] AND "Depression, Postpartum"[mh]' }));
  const url = mock.callsMatching("efetch.fcgi")[0].url;
  assert.match(url, /db=pmc&id=123(&|$)/, "the article is fetched by its number");
  assert.deepEqual(r.terms, ["Edinburgh Postnatal Depression Scale", "paternal"]);
  assert.equal(r.status, "ok");
  assert.deepEqual(r.counts, { "Edinburgh Postnatal Depression Scale": 1, paternal: 1 }, "the reference list is not read");
  assert.deepEqual(r.passages.map((p: any) => [p.section, p.match]), [["Methods", "Edinburgh Postnatal Depression Scale"], ["Keywords", "Paternal"]]);
  assert.equal(r.note, "");
  assert.equal(r.url, "https://pmc.ncbi.nlm.nih.gov/articles/PMC123/");
});

test("pmc_passages says when the publisher withholds the text, and fetches nothing when there is no full-text keyword", async () => {
  mock = installMockFetch([{ match: "efetch.fcgi", body: "<pmc-articleset><article><front/><!--The publisher of this article does not allow downloading of the full text in XML form.--></article></pmc-articleset>" }]);
  const closed = payload(await call("reviewseed_pmc_passages", { pmcid: "123", terms: ["wheeze"] }));
  assert.equal(closed.status, "not-allowed");
  assert.match(closed.note, /^The publisher does not let PubMed Central give out this article's text/);

  const none = payload(await call("reviewseed_pmc_passages", { pmcid: "PMC123", query: '"wheeze"[tiab]' }));
  assert.equal(none.note, "The search has no keyword searched in full text, so there is no passage to show.");
  assert.equal(mock.callsMatching("efetch.fcgi").length, 1, "no fetch for a search with no full-text keyword");
});
