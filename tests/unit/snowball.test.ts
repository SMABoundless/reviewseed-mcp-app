// Snowballing: the parts that are this app's own (not shared with the website).
import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanSeedIds } from "../../server/snowball-run.js";
import { rankCandidates } from "../../server/snowball.js";
import { summarize, type PanelState } from "../../src/fold-summary.js";

test("PMIDs are cleaned: a prefix is dropped, repeats and non-PMIDs are left out, order is kept", () => {
  assert.deepEqual(cleanSeedIds(["PMID: 30567716", " 25693014 ", "30567716", "EJ1234567", "10.1000/x", "", "pmid 9500320"]), ["30567716", "25693014", "9500320"]);
});

test("PMCIDs are kept as seeds, written PMC and digits, beside PMIDs", () => {
  assert.deepEqual(cleanSeedIds(["PMC9302215", "pmc 8000000", "PMCID: PMC7000001", "PMC9302215", "35892125", "PMCX1"]), ["PMC9302215", "PMC8000000", "PMC7000001", "35892125"]);
});

test("ranking does not change what it was given", () => {
  const read = [{ backward: [{ id: "10", citations: 1 }], forward: null }];
  const before = JSON.stringify(read);
  rankCandidates(["1"], read);
  assert.equal(JSON.stringify(read), before);
});

const state = (over: Partial<PanelState> = {}): PanelState => ({
  sourceLabel: "PubMed", vocabLabel: "MeSH", mode: "search", query: "", shown: 0, total: 0, page: 1,
  loading: false, error: "", pulled: 0, unmatched: 0, poolSize: 0, ...over,
});

test("a folded panel showing snowball candidates says so, and counts candidates", () => {
  const s = summarize(state({ shown: 25, total: 312, snowballSeeds: 3, pulled: 1 }));
  assert.equal(s.title, "Snowball from 3 seeds");
  assert.deepEqual(s.facts, ["312 candidates"]);
  assert.deepEqual(s.alerts, [{ tone: "bad", text: "1 retracted" }]);
});

test("snowball candidates shown from the paste tab do not repeat the lookup's unmatched count", () => {
  const s = summarize(state({ mode: "paste", shown: 5, total: 5, snowballSeeds: 1, unmatched: 2 }));
  assert.equal(s.title, "Snowball from 1 seed");
  assert.deepEqual(s.alerts, []);
});
