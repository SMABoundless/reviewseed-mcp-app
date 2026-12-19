// Cross-repo parity for where a full-text keyword matched: the MCP app's half.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fullTextTermsIn, jatsPassages, PASSAGE_REACH, PASSAGES_PER_TERM, passagesNote } from "../../server/passages.js";

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "passages-parity.json");
const fx = JSON.parse(fs.readFileSync(FIXTURE, "utf-8"));

test("passages fixture is non-empty (guards against a silently truncated file)", () => {
  assert.ok(fx.terms.length >= 3 && fx.passages.length >= 7);
});

test("passages parity: the limits", () => {
  assert.equal(PASSAGES_PER_TERM, fx.perTerm);
  assert.equal(PASSAGE_REACH, fx.reach);
});

for (const c of fx.terms) {
  test(`passages parity: full-text keywords in ${JSON.stringify(c.query).slice(0, 60)}`, () => assert.deepEqual(fullTextTermsIn(c.query), c.expected));
}

for (const c of fx.passages) {
  test(`passages parity: ${c.name}`, () => {
    const f = jatsPassages(c.xml, c.terms);
    assert.deepEqual(f, c.expected);
    assert.equal(passagesNote(f), c.expectedNote);
  });
}
