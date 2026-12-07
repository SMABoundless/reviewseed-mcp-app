// The unmatched-entry report for pasted reference lists (server/lookup.ts).
// Pure functions, so every case is exact.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildUnmatched, cleanDoi, splitEntries, unmatchedSummary, withUnmatched, UNMATCHED_CAP,
} from "../../server/lookup.js";

const PMID_LINE = /^\s*(\d{7,8})\s*$/gm;
const DOI = /10\.\d{4,}\/\S+/g;
const base = {
  sourceLabel: "PubMed", accepts: "PMID or DOI", idPatterns: [PMID_LINE, DOI],
};

test("one entry per line when the list has no blank lines", () => {
  assert.deepEqual(splitEntries("30567716\r\n  12345678 \n\n"), ["30567716", "12345678"]);
});

test("blank lines separate references, so a wrapped reference stays one entry", () => {
  const text = "Smith J. A long title that wraps\nonto a second line. 2020.\n\nJones K. Another reference. 2021.";
  assert.deepEqual(splitEntries(text), [
    "Smith J. A long title that wraps\nonto a second line. 2020.",
    "Jones K. Another reference. 2021.",
  ]);
});

test("a DOI loses the punctuation it picks up at the end of a sentence", () => {
  assert.equal(cleanDoi("10.1000/abc.123."), "10.1000/abc.123");
  assert.equal(cleanDoi("10.1000/abc)"), "10.1000/abc");
  assert.equal(cleanDoi("10.1000/abc(1)x"), "10.1000/abc(1)x");
});

test("an identifier with no record is not-found; one with a record is not listed", () => {
  const r = buildUnmatched({
    ...base, text: "30567716\n99999999",
    requested: ["30567716", "99999999"], resolved: new Set(["30567716"]),
  });
  assert.deepEqual(r, { unmatched: [
    { text: "99999999", reason: "not-found", message: "PubMed has no record for 99999999." },
  ] });
});

test("an entry with no identifier is unrecognised, and says whether a title search was tried", () => {
  const long = "Smith J. A reference with no identifier in it at all. 2020.";
  const untried = buildUnmatched({ ...base, text: `30567716\n${long}`, requested: ["30567716"], resolved: new Set(["30567716"]) });
  assert.deepEqual(untried.unmatched, [
    { text: long, reason: "unrecognised", message: "No PMID or DOI recognised." },
  ]);
  const tried = buildUnmatched({ ...base, text: long, requested: [], resolved: new Set(), titleTried: new Set([long]) });
  assert.equal(tried.unmatched[0].message, "No PMID or DOI recognised, and no PubMed record matched it as a title.");
});

test("an entry matched by title is not listed", () => {
  const long = "Smith J. A reference matched on its title alone, no id. 2020.";
  const r = buildUnmatched({ ...base, text: long, requested: [], resolved: new Set(), titleTried: new Set([long]), titleMatched: new Set([long]) });
  assert.deepEqual(r.unmatched, []);
});

test("an entry whose identifier was not found is reported once, as not-found", () => {
  const r = buildUnmatched({ ...base, text: "PMID 99999999 Smith J. Some title.", idPatterns: [/(?:PMID|pmid)[:\s]*(\d{7,8})/g], requested: ["99999999"], resolved: new Set() });
  assert.deepEqual(r.unmatched.map(u => u.reason), ["not-found"]);
});

// A /g pattern keeps its position between .test() calls. Reusing the adapters'
// module-level patterns made every second identical entry read as unrecognised.
test("REGRESSION: global id patterns are safe to reuse across entries", () => {
  const r = buildUnmatched({
    ...base, text: "30567716\n30567717\n30567718",
    requested: ["30567716", "30567717", "30567718"], resolved: new Set(["30567716", "30567717", "30567718"]),
  });
  assert.deepEqual(r.unmatched, []);
});

test("a repeated bad identifier or entry is listed once", () => {
  const r = buildUnmatched({ ...base, text: "nonsense\nnonsense\n99999999", requested: ["99999999", "99999999"], resolved: new Set() });
  assert.deepEqual(r.unmatched.map(u => u.text), ["99999999", "nonsense"]);
});

test("a long list is capped, and says how many more there are", () => {
  const lines = Array.from({ length: UNMATCHED_CAP + 7 }, (_, i) => `entry number ${i}`);
  const r = buildUnmatched({ ...base, text: lines.join("\n"), requested: [], resolved: new Set() });
  assert.equal(r.unmatched.length, UNMATCHED_CAP);
  assert.equal(r.unmatchedMore, 7);
  assert.equal(unmatchedSummary(r), `${UNMATCHED_CAP + 7} pasted entries matched nothing.`);
});

test("the summary is singular for one entry and empty for none", () => {
  assert.equal(unmatchedSummary({ unmatched: [{ text: "x", reason: "not-found", message: "" }] }), "1 pasted entry matched nothing.");
  assert.equal(unmatchedSummary({ unmatched: [] }), "");
});

test("a lookup where everything matched carries no report at all", () => {
  const r = { articles: [] };
  assert.equal(withUnmatched(r, { unmatched: [] }), r);
});
