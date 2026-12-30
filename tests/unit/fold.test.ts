import { test } from "node:test";
import assert from "node:assert/strict";
import { foldKey, startsOpen, withFold } from "../../src/fold-state.js";
import { NO_RESULTS, summarize, type PanelState } from "../../src/fold-summary.js";
import { viewSettings, withViewSettings } from "../../server/view-settings.js";

const state = (over: Partial<PanelState> = {}): PanelState => ({
  sourceLabel: "PubMed", vocabLabel: "MeSH", mode: "search", query: "", shown: 0, total: 0, page: 1,
  loading: false, error: "", pulled: 0, unmatched: 0, poolSize: 0, ...over,
});

test("search panels start folded; the workspace opener and a hostless page start open", () => {
  assert.equal(startsOpen("reviewseed_search", undefined), false);
  assert.equal(startsOpen("reviewseed_lookup", "folded"), false);
  assert.equal(startsOpen("reviewseed_advanced_search", "open"), true);
  assert.equal(startsOpen("reviewseed_open", "folded"), true);
  assert.equal(startsOpen(undefined, "folded"), true);
});

test("a panel is remembered only when the host names the call that made it", () => {
  assert.equal(foldKey("reviewseed_search", 7), "reviewseed_search|7");
  assert.equal(foldKey("reviewseed_search", "abc"), "reviewseed_search|abc");
  assert.equal(foldKey("reviewseed_search", undefined), null);
});

test("remembered folds keep the newest and drop the oldest past the limit", () => {
  let entries: Record<string, boolean> = {};
  for (const k of ["a", "b", "c"]) entries = withFold(entries, k, true, 2);
  assert.deepEqual(Object.keys(entries), ["b", "c"]);
  entries = withFold(entries, "b", false, 2);
  assert.deepEqual(entries, { c: true, b: false });
});

test("REVIEWSEED_VIEWS_START: folded by default, open on request, a warning for anything else", () => {
  assert.deepEqual(viewSettings({}), { start: "folded", warning: null });
  assert.deepEqual(viewSettings({ REVIEWSEED_VIEWS_START: " Open " }), { start: "open", warning: null });
  const bad = viewSettings({ REVIEWSEED_VIEWS_START: "shut" });
  assert.equal(bad.start, "folded");
  assert.match(bad.warning ?? "", /"shut"/);
});

test("the setting is written on the page's html element", () => {
  assert.equal(withViewSettings('<!DOCTYPE html>\n<html lang="en"><head>', "open"), '<!DOCTYPE html>\n<html data-views-start="open" lang="en"><head>');
});

test("a folded search says its source, query, record count and pool size", () => {
  const s = summarize(state({ query: "burnout clinicians", shown: 10, total: 1204, poolSize: 12 }));
  assert.deepEqual(s, { label: "PubMed", title: "Search: “burnout clinicians”", facts: ["1,204 records", "pool: 12 terms"], alerts: [] });
});

test("later pages, single counts and long queries read correctly", () => {
  const s = summarize(state({ query: "x".repeat(100), shown: 1, total: 1, page: 3, poolSize: 1 }));
  assert.equal(s.title.length, "Search: “”".length + 70);
  assert.deepEqual(s.facts, ["1 record", "page 3", "pool: 1 term"]);
});

test("a search that found nothing is flagged, and a failure is flagged differently", () => {
  assert.deepEqual(summarize(state({ query: "zzz", error: NO_RESULTS })).alerts, [{ tone: "warn", text: "Nothing found" }]);
  assert.deepEqual(summarize(state({ query: "zzz", error: "Search failed." })).alerts, [{ tone: "bad", text: "Failed" }]);
});

test("a citation lookup counts what it found and flags entries that matched nothing", () => {
  const s = summarize(state({ mode: "paste", shown: 8, total: 8, unmatched: 2 }));
  assert.deepEqual(s, { label: "PubMed", title: "Citation lookup", facts: ["8 records"], alerts: [{ tone: "warn", text: "2 not matched" }] });
});

test("entries whose lookup failed are counted apart from entries that matched nothing", () => {
  const s = summarize(state({ mode: "paste", shown: 7, total: 7, unmatched: 2, unchecked: 1 }));
  assert.deepEqual(s.alerts, [{ tone: "warn", text: "2 not matched" }, { tone: "warn", text: "1 not checked" }]);
});

test("retracted records on the page are flagged on the folded line", () => {
  const s = summarize(state({ mode: "paste", shown: 8, total: 8, pulled: 1, unmatched: 2 }));
  assert.deepEqual(s.alerts, [{ tone: "bad", text: "1 retracted" }, { tone: "warn", text: "2 not matched" }]);
  assert.deepEqual(summarize(state({ mode: "vocab", shown: 8, pulled: 1 })).alerts, []);
});

test("an empty workspace, a running search and the vocabulary tab each have a title", () => {
  assert.equal(summarize(state()).title, "No search yet");
  assert.deepEqual(summarize(state({ query: "asthma", loading: true, error: "old" })), { label: "PubMed", title: "Search: “asthma”", facts: ["searching…"], alerts: [] });
  const vocab = summarize(state({ sourceLabel: "ERIC", vocabLabel: "Thesaurus", mode: "vocab", shown: 5, poolSize: 3 }));
  assert.deepEqual(vocab, { label: "ERIC", title: "Thesaurus explorer", facts: ["pool: 3 terms"], alerts: [] });
});
