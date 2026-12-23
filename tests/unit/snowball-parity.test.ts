// Cross-repo parity for snowballing: the MCP app's half.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bySeeds, citationsInWords, laterVersion, linksInWords, OPENALEX_REFERENCE, rankCandidates, seedNumbers, snowballMethods, snowballSummary } from "../../server/snowball.js";

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "snowball-parity.json");
const fx = JSON.parse(fs.readFileSync(FIXTURE, "utf-8"));

test("snowball fixture is non-empty (guards against a silently truncated file)", () => {
  assert.ok(fx.rank.length >= 6 && fx.words.length >= 5 && fx.citationWords.length >= 5 && fx.facts.length >= 8 && fx.seedNumbers.length >= 3 && fx.later.length >= 10);
});

for (const c of fx.rank) {
  test(`snowball parity: rank: ${c.name}`, () => {
    const ranked = rankCandidates(c.seedIds, c.read);
    assert.deepEqual(ranked, c.expected);
    assert.deepEqual(bySeeds(ranked), c.expectedBySeeds);
  });
}

for (const c of fx.seedNumbers) {
  test(`snowball parity: seed numbers: ${c.numbers.join(",")}`, () => assert.equal(seedNumbers(c.numbers), c.expected));
}

for (const c of fx.words) {
  test(`snowball parity: links in words: ${c.name}`, () => assert.equal(linksInWords(c.links), c.expected));
}

for (const c of fx.citationWords) {
  test(`snowball parity: citations in words: ${c.citations}`, () => assert.equal(citationsInWords(c.citations), c.expected));
}

test("snowball parity: the reference OpenAlex asks to be cited", () => assert.equal(OPENALEX_REFERENCE, fx.reference));

for (const c of fx.later) {
  test(`snowball parity: later version: ${c.name}`, () => assert.deepEqual(laterVersion(c.links, c.year, c.seedYears), c.expected));
}

for (const c of fx.facts) {
  test(`snowball parity: summary and methods: ${c.name}`, () => {
    assert.equal(snowballSummary(c.facts), c.expectedSummary);
    assert.equal(snowballMethods(c.facts), c.expectedMethods);
  });
}
