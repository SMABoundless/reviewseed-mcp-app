// Citation counts on PubMed and PubMed Central search results (2026-12-23):
// `citations` from OpenAlex on each record it holds, one request a page,
// counts kept between calls, a note instead of a failure, the allowance kept
// for snowballing, and no request for ERIC. The website's twin is checked by
// its tests/verify-citation-counts.mjs; the shared wording by snowball-parity.
import { test, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { startHarness, payload, type Harness } from "../helpers/harness.js";
import { clearCitationCache } from "../../server/citations.js";
import { resetOpenalexAllowance } from "../../server/openalex.js";
import { installMockFetch, esearchJson, efetchXml, ericJson, pmcSummaryJson, type MockFetch } from "../helpers/mock-fetch.js";

let h: Harness;
let mock: MockFetch | undefined;

// Never reads the UI resource, so leaves dist/ alone (see startHarness)
before(async () => { h = await startHarness({ ui: false }); });
after(async () => { await h.close(); });
beforeEach(() => { mock = undefined; clearCitationCache(); resetOpenalexAllowance(); delete process.env.REVIEWSEED_CITATION_COUNTS; });
afterEach(() => { mock?.restore(); });

const call = (name: string, args: Record<string, unknown> = {}) => h.client.callTool({ name, arguments: args });

/** An OpenAlex list holding the given ids with their counts. */
const oaCounts = (counts: Record<string, number>) => JSON.stringify({
  meta: { count: Object.keys(counts).length },
  results: Object.entries(counts).map(([id, n]) => ({
    ids: id.startsWith("PMC") ? { pmcid: `https://www.ncbi.nlm.nih.gov/pmc/articles/${id.slice(3)}` } : { pmid: `https://pubmed.ncbi.nlm.nih.gov/${id}` },
    cited_by_count: n,
  })),
});
const pubmed = (ids: string[], openalex: Record<string, unknown>) => installMockFetch([
  { match: "esearch.fcgi", body: esearchJson(ids, 42) },
  { match: "efetch.fcgi", body: efetchXml(ids.map(pmid => ({ pmid }))) },
  { match: "api.openalex.org", ...openalex },
]);
const openalexCalls = () => mock!.callsMatching("api.openalex.org");

test("pubmed search: one OpenAlex request for the page, counts on the records it holds", async () => {
  mock = pubmed(["111", "222", "333"], { body: oaCounts({ 111: 1234, 222: 0 }) });
  const r = payload(await call("reviewseed_search", { source: "pubmed", query: "x" }));
  assert.equal(openalexCalls().length, 1);
  const url = decodeURIComponent(openalexCalls()[0].url);
  assert.match(url, /filter=pmid:111\|222\|333&/);
  assert.ok(url.includes("select=ids,cited_by_count") && url.includes("include_pulled=true"), url);
  assert.deepEqual(r.articles.map((a: any) => a.citations), [1234, 0, undefined], "a record OpenAlex lacks has no count");
  assert.equal(r.citationsNote, undefined);
});

test("counts are kept: the same page again asks OpenAlex nothing", async () => {
  mock = pubmed(["111", "222"], { body: oaCounts({ 111: 5 }) });
  await call("reviewseed_search", { source: "pubmed", query: "x" });
  const r = payload(await call("reviewseed_search", { source: "pubmed", query: "x" }));
  assert.equal(openalexCalls().length, 1, "the second call is served from the cache");
  assert.equal(r.articles[0].citations, 5);
  assert.equal(r.articles[1].citations, undefined, "a record OpenAlex lacks is remembered as lacking");
});

test("OpenAlex failing: the search succeeds, once, with a note", async () => {
  mock = pubmed(["111"], { status: 503, body: "" });
  const r = payload(await call("reviewseed_search", { source: "pubmed", query: "x" }));
  assert.equal(r.error, undefined);
  assert.equal(r.articles.length, 1);
  assert.equal(r.articles[0].citations, undefined);
  assert.equal(openalexCalls().length, 1, "not retried");
  assert.equal(r.citationsNote, "Citation counts are not shown: OpenAlex, which supplies them, is having trouble (HTTP 503).");
});

test("OpenAlex unreachable: a note, not an error", async () => {
  mock = pubmed(["111"], { reject: "fetch failed" });
  const r = payload(await call("reviewseed_search", { source: "pubmed", query: "x" }));
  assert.equal(r.articles.length, 1);
  assert.equal(r.citationsNote, "Citation counts are not shown: OpenAlex, which supplies them, did not answer in time.");
});

test("below the reserve, no request: what is left is kept for snowballing", async () => {
  mock = pubmed(["111"], { body: oaCounts({ 111: 7 }), headers: { "x-ratelimit-remaining-usd": "0.015" } });
  const first = payload(await call("reviewseed_search", { source: "pubmed", query: "x" }));
  assert.equal(first.articles[0].citations, 7, "the reply that reports $0.015 left is still used");
  mock.restore();
  mock = pubmed(["222"], { body: oaCounts({ 222: 1 }) });
  const r = payload(await call("reviewseed_search", { source: "pubmed", query: "y" }));
  assert.equal(openalexCalls().length, 0);
  assert.match(r.citationsNote, /what is left is kept for snowballing/);
});

test("pmc search asks by PMCID", async () => {
  mock = installMockFetch([
    { match: "esearch.fcgi", body: esearchJson(["9002"]) },
    { match: "esummary.fcgi", body: pmcSummaryJson([{ uid: "9002", title: "A PMC record" }]) },
    { match: "efetch.fcgi", body: '<?xml version="1.0"?><pmc-articleset></pmc-articleset>' },
    { match: "api.openalex.org", body: oaCounts({ PMC9002: 3 }) },
  ]);
  const r = payload(await call("reviewseed_search", { source: "pmc", query: "x[tiab]" }));
  assert.match(decodeURIComponent(openalexCalls()[0].url), /filter=pmcid:PMC9002&/);
  assert.equal(r.articles[0].citations, 3);
});

test("lookup, advanced search and author search carry counts too", async () => {
  mock = pubmed(["30000111"], { body: oaCounts({ 30000111: 9 }) });
  const lookup = payload(await call("reviewseed_lookup", { source: "pubmed", text: "PMID: 30000111" }));
  assert.equal(lookup.articles[0].citations, 9);
  const adv = payload(await call("reviewseed_advanced_search", { source: "pubmed", rows: [{ field: "tiab", value: "x" }], run: true }));
  assert.equal(adv.articles[0].citations, 9);
  const author = payload(await call("reviewseed_author_search", { source: "pubmed", name: "Doe J" }));
  assert.equal(author.articles[0].citations, 9);
  assert.equal(openalexCalls().length, 1, "all from the one cached count");
});

test("ERIC: no OpenAlex request", async () => {
  mock = installMockFetch([{ match: "api.ies.ed.gov", body: ericJson([{ id: "EJ1", title: "An ERIC record", doi: "10.1000/x" }]) }]);
  const r = payload(await call("reviewseed_search", { source: "eric", query: "teaching" }));
  assert.equal(r.articles.length, 1);
  assert.equal(mock.callsMatching("api.openalex.org").length, 0);
  assert.equal(r.articles[0].citations, undefined);
});

test("REVIEWSEED_CITATION_COUNTS=off asks OpenAlex nothing", async () => {
  process.env.REVIEWSEED_CITATION_COUNTS = "off";
  mock = pubmed(["111"], { body: oaCounts({ 111: 9 }) });
  const r = payload(await call("reviewseed_search", { source: "pubmed", query: "x" }));
  assert.equal(openalexCalls().length, 0);
  assert.equal(r.articles[0].citations, undefined);
  assert.equal(r.citationsNote, undefined);
});
