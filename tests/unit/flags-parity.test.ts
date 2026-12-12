// Cross-repo parity for retraction and withdrawal flags: the MCP app's half.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flagCoverageNote, isPulled, pulledSummary, recordFlags } from "../../server/flags.js";
import type { Source } from "../../server/types.js";

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "flags-parity.json");
const fx = JSON.parse(fs.readFileSync(FIXTURE, "utf-8"));

test("flags fixture is non-empty (guards against a silently truncated file)", () => {
  assert.ok(fx.cases.length >= 10 && fx.summaries.length >= 3);
});

for (const c of fx.cases) {
  test(`flags parity: ${c.name}`, () => {
    // The whole flag, so the badge wording is pinned as well as the kind
    assert.deepEqual(recordFlags(c.record), c.expected.map((k: string) => fx.flags[k]));
  });
}

for (const c of fx.summaries) {
  test(`flags parity: summary: ${c.name}`, () => assert.equal(pulledSummary(c.records), c.expected));
}

for (const [source, expected] of Object.entries(fx.coverage)) {
  test(`flags parity: coverage note for ${source}`, () => assert.equal(flagCoverageNote(source as Source), expected));
}

test("a record counts as pulled exactly when one of its flags is of the bad tone", () => {
  for (const c of fx.cases) {
    assert.equal(isPulled(c.record), c.expected.some((k: string) => fx.flags[k].tone === "bad"), c.name);
  }
});
