// Cross-repo parity for "what full text adds": the MCP app's half. The
// website's tests/verify-parity.mjs runs the same fixture against its
// page-globals.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FULL_TEXT_LINK_LIMIT, fullTextCautions, fullTextFields, fullTextMethods, fullTextSummary } from "../../server/full-text.js";

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "full-text-parity.json");
const fx = JSON.parse(fs.readFileSync(FIXTURE, "utf-8"));

test("full-text fixture is non-empty (guards against a silently truncated file)", () => {
  assert.ok(fx.fields.length >= 5 && fx.facts.length >= 14);
});

test("full-text parity: the link limit", () => assert.equal(FULL_TEXT_LINK_LIMIT, fx.linkLimit));

for (const c of fx.fields) {
  test(`full-text parity: fields: ${c.name}`, () => assert.deepEqual(fullTextFields(c.keywords, c.kwFields, c.mode), c.expected));
}

for (const c of fx.facts) {
  test(`full-text parity: summary, methods and cautions: ${c.name}`, () => {
    assert.equal(fullTextSummary(c.facts), c.expectedSummary);
    assert.equal(fullTextMethods(c.facts), c.expectedMethods);
    assert.deepEqual(fullTextCautions(c.facts), c.expectedCautions);
  });
}
