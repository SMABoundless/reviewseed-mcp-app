// Cross-repo parity for the unmatched-entry report: the MCP app's half.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildUnmatched, splitEntries, unmatchedSummary, UNMATCHED_CAP } from "../../server/lookup.js";

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "lookup-parity.json");
const fx = JSON.parse(fs.readFileSync(FIXTURE, "utf-8"));

test("lookup fixture is non-empty (guards against a silently truncated file)", () => {
  assert.ok(fx.split.length >= 3 && fx.unmatched.length >= 8 && fx.summaries.length >= 3);
});

for (const c of fx.split) {
  test(`lookup parity: split: ${c.name}`, () => assert.deepEqual(splitEntries(c.text), c.expected));
}

for (const c of fx.unmatched) {
  test(`lookup parity: ${c.name}`, () => {
    const i = c.input;
    const report = buildUnmatched({
      text: i.text, sourceLabel: i.sourceLabel, accepts: i.accepts,
      idPatterns: i.idPatterns.map((p: { source: string; flags: string }) => new RegExp(p.source, p.flags)),
      requested: i.requested, resolved: new Set(i.resolved),
      titleTried: i.titleTried && new Set(i.titleTried), titleMatched: i.titleMatched && new Set(i.titleMatched),
      unchecked: i.unchecked && new Set(i.unchecked),
    });
    assert.deepEqual(report, c.expected);
  });
}

for (const c of fx.summaries) {
  test(`lookup parity: summary: ${c.name}`, () => assert.equal(unmatchedSummary(c.report), c.expected));
}

test("lookup parity: a long list is capped at the fixture's cap, and says how many more", () => {
  assert.equal(UNMATCHED_CAP, fx.cap);
  const lines = Array.from({ length: fx.cap + 7 }, (_, n) => `entry number ${n}`);
  const r = buildUnmatched({ text: lines.join("\n"), sourceLabel: "PubMed", accepts: "PMID or DOI", idPatterns: [], requested: [], resolved: new Set() });
  assert.equal(r.unmatched.length, fx.cap);
  assert.equal(r.unmatchedMore, 7);
});
