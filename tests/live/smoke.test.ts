// LIVE suite — hits the real PubMed / ERIC / ClinicalTrials.gov / NLM APIs.
// Deliberately NOT part of `npm test`; run with `npm run test:live`.
//
// Purpose is narrow and different from the mocked suites: catch UPSTREAM drift
// that mocks can't see — an API moving, renaming a field, or changing response
// shape. This project has already been bitten by exactly that (ERIC moved from
// api.eric.ed.gov to api.ies.ed.gov with a breaking schema change, and its
// `descriptor` field became `subject`).
//
// Assertions are deliberately loose — shape and plausibility, not exact counts,
// which legitimately change day to day. Occasional 429s are expected here; a
// single red run is not necessarily a regression, a persistent one is.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pubmedSearch } from "../../server/pubmed.js";
import { ericSearch } from "../../server/eric.js";
import { ctSearch } from "../../server/trials.js";
import { meshVocabSearch, meshVocabDetails } from "../../server/mesh.js";
import { runSnowball } from "../../server/snowball-run.js";
import { compareFullText, fullTextPage } from "../../server/full-text-run.js";
import { pmcArticleXml, pmcSearch } from "../../server/pmc.js";
import { restrictToIds } from "../../server/query.js";
import { jatsPassages } from "../../server/passages.js";

const TIMEOUT = 30_000;

test("PubMed: esearch + efetch still return the fields we parse", { timeout: TIMEOUT }, async () => {
  const r = await pubmedSearch("gabapentin neuropathic pain", 1, 3);
  assert.ok(!r.error, `unexpected error: ${r.error}`);
  assert.ok(r.total > 0, "expected a non-zero total");
  assert.ok(r.articles.length > 0, "expected at least one article");
  const a = r.articles[0];
  assert.match(a.pmid, /^\d+$/, "pmid should be numeric");
  assert.ok(a.title.length > 0, "title should be populated");
  assert.ok(a.url.includes(a.pmid), "url should link to the record");
});

test("ERIC: Solr endpoint still returns the id/title/subject shape", { timeout: TIMEOUT }, async () => {
  const r = await ericSearch("reading comprehension", 1, 3);
  assert.ok(!r.error, `unexpected error: ${r.error}`);
  assert.ok(r.total > 0, "expected a non-zero total");
  const a = r.articles[0];
  assert.match(a.pmid, /^E[JD]\d+$/, "expected an EJ/ED accession number");
  assert.ok(a.title.length > 0);
  assert.ok(Array.isArray(a.eric), "descriptors should live in the `eric` array (field is `subject` upstream)");
});

test("ClinicalTrials.gov: v2 API still returns protocolSection + derived MeSH", { timeout: TIMEOUT }, async () => {
  const r = await ctSearch("asthma", 1);
  assert.ok(!r.error, `unexpected error: ${r.error}`);
  assert.ok(r.total > 0, "expected a non-zero total");
  const a = r.articles[0];
  assert.match(a.pmid, /^NCT\d{8}$/, "expected an NCT id");
  assert.ok(a.title.length > 0);
});

test("NLM MeSH: entry-term lookup + SPARQL still resolve a synonym to its descriptor", { timeout: TIMEOUT }, async () => {
  const rows = await meshVocabSearch("heart attack");
  const hit = rows.find(r => r.label === "Myocardial Infarction");
  assert.ok(hit, 'expected "heart attack" to resolve to Myocardial Infarction');
  assert.equal(hit!.via, "Heart Attack", "expected the USE cross-reference");
  assert.equal(hit!.id, "D009203");
});

test("NLM MeSH: details still return scope note, entry terms and hierarchy", { timeout: TIMEOUT }, async () => {
  const d = await meshVocabDetails("Myocardial Infarction", "D009203");
  assert.ok(d.scopeNote.length > 0, "expected a scope note");
  assert.ok(d.terms.includes("Heart Attack"), "expected entry terms");
  assert.ok(d.bt.length > 0, "expected broader descriptors");
  assert.ok(d.nt.length > 0, "expected narrower descriptors");
});

// Documents the verified asymmetry that reviewseed_search's description warns
// about. If this ever flips, the tool description needs updating.
test("truncation: PubMed/ERIC expand a trailing *, ClinicalTrials.gov does not", { timeout: TIMEOUT }, async () => {
  const [ericTrunc, ericExact] = [await ericSearch("teen*", 1, 1), await ericSearch("teenager", 1, 1)];
  assert.ok(
    ericTrunc.total > ericExact.total,
    `ERIC truncation should broaden (got ${ericTrunc.total} vs ${ericExact.total})`,
  );

  const [ctTrunc, ctExact] = [await ctSearch("diabet*", 1), await ctSearch("diabetes", 1)];
  assert.ok(
    ctTrunc.total < ctExact.total,
    `ClinicalTrials.gov should NOT truncate — "*" is literal (got ${ctTrunc.total} vs ${ctExact.total}). ` +
    "If this now passes as truncation, update reviewseed_search's tool description.",
  );
});

// Costs three OpenAlex list requests ($0.0003 of the day's allowance).
test("OpenAlex: a PubMed record still resolves by PMID and yields cited and citing PubMed records", { timeout: TIMEOUT }, async () => {
  const r = await runSnowball(["29466592"], { direction: "both", citationsPerSeed: 200, citingOrder: "most_cited", minSeeds: 1, limit: 3 });
  assert.ok(!("error" in r), `unexpected error: ${"error" in r ? r.error : ""}`);
  if ("error" in r) return;
  const seed = r.snowball.seeds[0];
  assert.equal(seed.found, true);
  assert.ok((seed.references ?? 0) > 20, "expected the seed's reference list");
  assert.ok((seed.referencesInPubmed ?? 0) > 20, "expected most of its references to carry a PMID");
  assert.ok((seed.citing ?? 0) > 200, "expected PubMed-indexed citing records");
  assert.equal(r.articles.length, 3);
  assert.ok(r.articles.every(a => /^\d+$/.test(a.pmid) && r.snowball.links[a.pmid]), "each record returned carries its links");
});

// PMC9302215 is an open article with PMID 35892125. Costs two OpenAlex list
// requests when read backward only.
test("OpenAlex: a PubMed Central record still resolves by PMCID, and is never its own candidate", { timeout: TIMEOUT }, async () => {
  const r = await runSnowball(["PMC9302215"], { direction: "backward", citationsPerSeed: 200, citingOrder: "most_cited", minSeeds: 1, limit: 3 });
  assert.ok(!("error" in r), `unexpected error: ${"error" in r ? r.error : ""}`);
  if ("error" in r) return;
  assert.equal(r.snowball.seeds[0].pmid, "PMC9302215");
  assert.equal(r.snowball.seeds[0].found, true);
  assert.ok(r.articles.length > 0, "expected cited PubMed records");
  assert.ok(!r.articles.some(a => a.pmid === "35892125"), "the seed's own PMID is not a candidate");
  assert.match(r.snowball.methods, /starting from 1 PubMed Central record\./);
});

// efetch db=pmc still gives out an open article's body, and still says so
// when a publisher withholds it; the passages rest on both
test("PubMed Central: an open article's text still yields passages; a withheld one still says so", { timeout: TIMEOUT }, async () => {
  const open = jatsPassages(await pmcArticleXml("PMC9302215"), ["trauma*"]);
  assert.equal(open.status, "ok");
  assert.ok((open.counts["trauma*"] ?? 0) > 3, "expected the keyword in the article's text");
  assert.ok(open.passages.length > 0 && open.passages.some(p => p.section && p.section !== "Title"), "expected passages from titled sections");
  const closed = jatsPassages(await pmcArticleXml("PMC2000000"), ["the"]);
  assert.equal(closed.status, "not-allowed");
});

// The history server, elink's neighbor_history and the [sb] and [pmid] ranges
// are what the full-text report rests on; a change to any of them shows here.
test("NCBI history server: a full-text comparison still matches PubMed Central to PubMed", { timeout: 60_000 }, async () => {
  const pubmed = '"semaglutide"[tiab] AND ("gallstones"[tiab] OR "cholelithiasis"[tiab])';
  const pmc = '"semaglutide"[tiab] AND ("gallstones"[body] OR "cholelithiasis"[body])';
  const r = await compareFullText(pubmed, pmc);
  assert.ok(r.pmcTotal > r.pubmedTotal, "expected full text to find more than title and abstract");
  assert.ok(r.overlap !== null && r.overlap > 0, "expected some records found by both");
  assert.ok(r.added !== null && r.added > 0, "expected records added by full text");
  assert.equal(r.overlap! + r.added!, r.pmcTotal);
  assert.equal(r.listed, "added");
  assert.ok(r.history, "expected a saved set of added records");
  const page = await fullTextPage(r.history!, 1, 3);
  assert.equal(page.length, 3);
  assert.ok(page.every(a => /^PMC\d+$/.test(a.pmid) && a.title.length > 0), "expected PubMed Central records");
});

// More seeds than a page of results: each source must send every match it counts
test("Recall: a search restricted to 12 records gets all 12 back, from every source", { timeout: 4 * TIMEOUT }, async () => {
  const trials = ["102", "104", "105", "106", "107", "108", "110", "112", "113", "114", "115", "116"].map(n => `NCT${n.padStart(8, "0")}`);
  const pubmed = (await pubmedSearch("asthma", 1, 12)).articles.map(a => a.pmid);
  const pmc = (await pmcSearch("asthma[title]", 1, 12)).articles.map(a => a.pmid);
  const eric = (await ericSearch("reading comprehension", 1, 12)).articles.map(a => a.pmid);
  for (const [source, ids, search] of [
    ["trials", trials, ctSearch], ["pubmed", pubmed, pubmedSearch], ["pmc", pmc, pmcSearch], ["eric", eric, ericSearch],
  ] as const) {
    assert.equal(ids.length, 12, `${source}: 12 records to look for`);
    const r = await search(restrictToIds(source, "", ids), 1, ids.length);
    assert.ok(!r.error, `${source}: ${r.error}`);
    assert.equal(r.total, 12, source);
    assert.deepEqual(r.articles.map(a => a.pmid).sort(), [...ids].sort(), source);
  }
});
