// Cross-repo parser parity (MCP app's half): identical upstream bytes in,
// identical Article objects out. The website asserts the same expectations
// against its own parsers.
//
// Also doubles as a snapshot guard — if a parser changes behavior, this fails
// with "stale", prompting `npm run snapshot` and a matching website check.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { efetchXml } from "../../server/pubmed.js";
import { parseEricDoc } from "../../server/eric.js";
import { parseCtStudy } from "../../server/trials.js";

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures");
const inputs = JSON.parse(fs.readFileSync(path.join(DIR, "parser-inputs.json"), "utf-8"));
const expected = JSON.parse(fs.readFileSync(path.join(DIR, "parser-expected.json"), "utf-8"));

const json = (v: unknown) => JSON.parse(JSON.stringify(v));

test("efetchXml parses the canonical PubMed payload as expected", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(inputs.efetchXml, { status: 200 })) as typeof fetch;
  try {
    assert.deepEqual(json(await efetchXml(inputs.efetchPmids)), expected.pubmed,
      "PubMed parser output changed — run `npm run snapshot`, then verify the website agrees");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("parseEricDoc parses the canonical ERIC doc as expected", () => {
  assert.deepEqual(json(parseEricDoc(inputs.ericDoc)), expected.eric);
});

test("parseCtStudy parses the canonical ClinicalTrials.gov study as expected", () => {
  assert.deepEqual(json(parseCtStudy(inputs.ctStudy)), expected.trials);
});

// Spot-assertions on the awkward cases the payloads deliberately include, so a
// regression names the specific behavior rather than just diffing a big object.
test("PubMed: markup is stripped from the title", () => {
  assert.equal(expected.pubmed["30567716"].title, "Attachment and burnout in clinicians.");
});

test("PubMed: a MedlineDate (no <Year>) still yields a 4-digit year", () => {
  assert.equal(expected.pubmed["22486677"].year, "1998");
});

test("PubMed: authors are capped at 4 and duplicate MeSH headings are de-duplicated", () => {
  assert.equal(expected.pubmed["30567716"].authors.length, 4);
  assert.deepEqual(expected.pubmed["30567716"].mesh, ["Burnout, Professional", "Humans"]);
});

test("PubMed: single-character keywords are dropped; multi-part abstracts are joined", () => {
  assert.deepEqual(expected.pubmed["30567716"].keywords, ["mindfulness", "burnout"]);
  assert.equal(expected.pubmed["30567716"].abstract, "First part. Second part.");
});

// Books. Both parsers once read <PubmedArticle> only, so every book and book
// chapter (<PubmedBookArticle>) vanished from its page while the total still
// counted it. Found 2026-12-16: a page asked for 25 records came back with 24.
test("PubMed: a book record is read, not dropped", () => {
  assert.deepEqual(Object.keys(expected.pubmed).sort(), [...inputs.efetchPmids].sort());
});

test("PubMed: a whole book takes its title from BookTitle and names its publisher where a journal would be", () => {
  const book = expected.pubmed["42866500"];
  assert.equal(book.title, "Comparative Effectiveness of Direct Admission and Admission Through Emergency Departments for Children");
  assert.equal(book.journal, "Patient-Centered Outcomes Research Institute (PCORI)");
  assert.equal(book.year, "2025");
  assert.equal(book.doi, "10.25302/03.2025.IHS.2018C212902IC");
  assert.equal(book.authors.length, 4);
  assert.deepEqual(book.mesh, []);
});

test("PubMed: a chapter keeps its own title and names its book, with markup stripped from both", () => {
  const chapter = expected.pubmed["20301510"];
  assert.equal(chapter.title, "FBN1-Related Marfan Syndrome");
  assert.equal(chapter.journal, "GeneReviews\u00ae");
});

test("PubMed: a chapter is credited to its own authors, not the book's editors", () => {
  assert.deepEqual(expected.pubmed["20301510"].authors, ["Dietz H"]);
});

test("PubMed: a chapter is dated by its ContributionDate, not the book's older PubDate", () => {
  assert.equal(expected.pubmed["20301510"].year, "2001");
});

test("PubMed: a book and a chapter say which they are in `kind`; a journal article carries none", () => {
  assert.equal(expected.pubmed["42866500"].kind, "book");
  assert.equal(expected.pubmed["20301510"].kind, "chapter");
  assert.equal("kind" in expected.pubmed["30567716"], false);
  assert.equal("kind" in expected.pubmed["22486677"], false);
});

test("PubMed: a journal article gives the journal's full title, and the abbreviation only when there is no title", () => {
  // The abbreviation is in the input beside the title, so this fails if the parser prefers it
  assert.match(inputs.efetchXml, /<Title>Advances in health sciences education : theory and practice<\/Title><ISOAbbreviation>Adv Health Sci Educ</);
  assert.equal(expected.pubmed["30567716"].journal, "Advances in health sciences education : theory and practice");
  assert.equal(expected.pubmed["22486677"].journal, "J Old");
});

test("ERIC: array-valued title is unwrapped, blank/whitespace descriptors cleaned", () => {
  assert.equal(expected.eric.title, "The Science of Reading Comprehension Instruction");
  assert.deepEqual(expected.eric.eric, ["Reading Comprehension", "Reading Instruction"]);
});

test("Trials: NA phase filtered, phases humanized, condition+intervention MeSH merged", () => {
  assert.deepEqual(expected.trials.pubtypes, ["INTERVENTIONAL", "Phase 2", "Phase 3"]);
  assert.deepEqual(expected.trials.mesh, ["Asthma", "Lung Diseases", "Budesonide"]);
  assert.equal(expected.trials.ctStatus, "Active, not recruiting");
});
