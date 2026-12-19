// What full text adds, the network half: which records a comparison counts as
// shared and as added, on every route the runner can take, against a fake
// NCBI that works the sets out for real (tests/helpers/fake-ncbi.ts).
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { compareFullText, fullTextPage, HistoryExpired } from "../../server/full-text-run.js";
import { installFakeNcbi, type FakeNcbi, type PmcRecord } from "../helpers/fake-ncbi.js";
import { summarize, type PanelState } from "../../src/fold-summary.js";

const PMC_Q = '"photovoice"[body]';
const PUBMED_Q = '"photovoice"[tiab]';

// Ten PubMed Central records. The PubMed search finds 1001-1004 and 1008,
// plus two records PubMed Central does not hold.
//   shared:  101-104 (linked), 108 (has a PMID, not linked yet)
//   added:   105, 110 (linked, PubMed misses them), 109 (not linked yet, missed),
//            106, 107 (no PubMed record)
const RECORDS: PmcRecord[] = [
  { uid: "101", pmid: "1001" }, { uid: "102", pmid: "1002" }, { uid: "103", pmid: "1003" }, { uid: "104", pmid: "1004" },
  { uid: "105", pmid: "1005" },
  { uid: "106" }, { uid: "107" },
  { uid: "108", pmid: "1008", linked: false },
  { uid: "109", pmid: "1009", linked: false },
  { uid: "110", pmid: "1010" },
];
const PUBMED_IDS = ["1001", "1002", "1003", "1004", "1008", "2000", "2001"];

let fake: FakeNcbi | undefined;
afterEach(() => { fake?.restore(); fake = undefined; });
const install = (over: Partial<Parameters<typeof installFakeNcbi>[0]> = {}) =>
  (fake = installFakeNcbi({ pmcQuery: PMC_Q, pmcRecords: RECORDS, pubmedQuery: PUBMED_Q, pubmedIds: PUBMED_IDS, ...over }));

const EXPECTED = { pmcTotal: 10, pubmedTotal: 7, overlap: 5, added: 5, addedInPubmed: 3, notInPubmed: 2, unlinked: 0, listed: "added" };
const counts = (r: Awaited<ReturnType<typeof compareFullText>>) =>
  ({ pmcTotal: r.pmcTotal, pubmedTotal: r.pubmedTotal, overlap: r.overlap, added: r.added, addedInPubmed: r.addedInPubmed, notInPubmed: r.notInPubmed, unlinked: r.unlinked, listed: r.listed });
const listedUids = async (r: Awaited<ReturnType<typeof compareFullText>>) =>
  (await fullTextPage(r.history!, 1, 50)).map(a => a.pmid).sort();

test("a PubMed search within the link limit: its records are linked into PubMed Central", async () => {
  install();
  const r = await compareFullText(PUBMED_Q, PMC_Q);
  assert.deepEqual(counts(r), EXPECTED);
  assert.deepEqual(fake!.links, [{ from: "pubmed", to: "pmc", size: 7 }]);
  assert.deepEqual(await listedUids(r), ["PMC105", "PMC106", "PMC107", "PMC109", "PMC110"]);
});

test("a record with a PMID but no link yet, which the PubMed search finds, is shared and not added", async () => {
  install();
  const r = await compareFullText(PUBMED_Q, PMC_Q);
  const uids = await listedUids(r);
  assert.ok(!uids.includes("PMC108"), "108 is found by the PubMed search through its PMID");
  assert.ok(uids.includes("PMC109"), "109 has a PMID the PubMed search does not find");
  assert.ok(fake!.terms.some(t => /^pubmed: #\d+ AND \(1008\[uid\] OR 1009\[uid\]\)$/.test(t)), "the unlinked records are checked by PMID");
});

test("a PubMed search over the limit: PubMed Central's linked records are carried across instead", async () => {
  install();
  // 7 PubMed records exceed a limit of 6; the 6 linked PMC records do not
  const r = await compareFullText(PUBMED_Q, PMC_Q, { linkLimit: 6 });
  assert.deepEqual(counts(r), EXPECTED);
  assert.deepEqual(fake!.links.map(l => `${l.from}>${l.to}`), ["pmc>pubmed", "pubmed>pmc"]);
  assert.ok(fake!.links.every(l => l.size <= 6), `no set over the limit is linked: ${JSON.stringify(fake!.links)}`);
  assert.deepEqual(await listedUids(r), ["PMC105", "PMC106", "PMC107", "PMC109", "PMC110"]);
});

test("both sides over the limit: nothing is linked, and only the records not in PubMed are listed", async () => {
  install();
  const r = await compareFullText(PUBMED_Q, PMC_Q, { linkLimit: 5 });
  assert.deepEqual(counts(r), { pmcTotal: 10, pubmedTotal: 7, overlap: null, added: null, addedInPubmed: null, notInPubmed: 2, unlinked: 0, listed: "not-in-pubmed" });
  assert.deepEqual(fake!.links, [], "a set over the limit is never linked: NCBI would answer short");
  assert.deepEqual(await listedUids(r), ["PMC106", "PMC107"]);
});

test("too many unlinked records to check one by one: they stay added and are counted", async () => {
  install();
  const r = await compareFullText(PUBMED_Q, PMC_Q, { unlinkedCheckMax: 1 });
  assert.equal(r.unlinked, 2);
  assert.equal(r.added, 6, "108 cannot be checked, so it stays among the added");
  assert.equal(r.overlap, 4);
});

test("a PubMed search that finds nothing: every PubMed Central record is added, with no link", async () => {
  install({ pubmedIds: [] });
  const r = await compareFullText(PUBMED_Q, PMC_Q);
  assert.deepEqual(counts(r), { pmcTotal: 10, pubmedTotal: 0, overlap: 0, added: 10, addedInPubmed: 8, notInPubmed: 2, unlinked: 0, listed: "added" });
  assert.deepEqual(fake!.links, []);
});

test("PubMed records none of which PubMed Central holds: no link back, and every PMC record is added", async () => {
  install({ pubmedIds: ["2000", "2001"] });
  const r = await compareFullText(PUBMED_Q, PMC_Q);
  assert.equal(r.overlap, 0);
  assert.equal(r.added, 10);
});

test("PubMed Central finds nothing: zeros and nothing to list", async () => {
  install({ pmcRecords: [] });
  const r = await compareFullText(PUBMED_Q, PMC_Q);
  assert.deepEqual(counts(r), { pmcTotal: 0, pubmedTotal: 7, overlap: 0, added: 0, addedInPubmed: 0, notInPubmed: 0, unlinked: 0, listed: "added" });
  assert.equal(r.history, null);
});

test("full text adds nothing: no list", async () => {
  install({ pmcRecords: RECORDS.slice(0, 4) });
  const r = await compareFullText(PUBMED_Q, PMC_Q);
  assert.equal(r.added, 0);
  assert.equal(r.overlap, 4);
  assert.equal(r.history, null);
});

test("the link service failing is an error, not an empty match", async () => {
  install({ failLinks: true });
  await assert.rejects(compareFullText(PUBMED_Q, PMC_Q), /link service did not answer/);
});

test("the added records page in order, as full records, each with its PMID when it has one", async () => {
  install();
  const r = await compareFullText(PUBMED_Q, PMC_Q);
  const first = await fullTextPage(r.history!, 1, 3);
  const second = await fullTextPage(r.history!, 2, 3);
  assert.equal(first.length, 3);
  assert.equal(second.length, 2);
  const all = [...first, ...second];
  assert.equal(new Set(all.map(a => a.pmid)).size, 5, "no record repeats across pages");
  assert.equal(all.find(a => a.pmid === "PMC105")?.pubmedId, "1005");
  assert.equal(all.find(a => a.pmid === "PMC106")?.pubmedId, undefined);
  assert.ok(all.every(a => a.src === "pmc"));
});

test("a set NCBI has let go raises HistoryExpired, never a page of nothing", async () => {
  install();
  const r = await compareFullText(PUBMED_Q, PMC_Q);
  fake!.expire();
  await assert.rejects(fullTextPage(r.history!, 1, 10), (e: unknown) => e instanceof HistoryExpired);
});

// The folded panel's one line, when the list shows what full text adds
const panel = (over: Partial<PanelState> = {}): PanelState => ({
  sourceLabel: "PubMed Central", vocabLabel: "MeSH", mode: "search", query: '"photovoice"[body]', shown: 10, total: 237, page: 2,
  loading: false, error: "", pulled: 0, unmatched: 0, poolSize: 4, ...over,
});

test("a folded panel showing what full text adds says so, and counts the added records", () => {
  const s = summarize(panel({ fullText: true }));
  assert.equal(s.title, "What full text adds");
  assert.deepEqual(s.facts, ["237 added records", "page 2", "pool: 4 terms"]);
});
