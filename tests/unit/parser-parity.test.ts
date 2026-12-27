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
import { parsePmcJats, parsePmcSummaries, pmcRecords } from "../../server/pmc.js";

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

// PubMed Central is read in three steps: summaries, the PubMed records they
// point at, and PMC's own XML for the records with no PubMed record.
test("pmcRecords builds the canonical PubMed Central records as expected", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(inputs.pmcPubmedXml, { status: 200 })) as typeof fetch;
  try {
    const pubmed = await efetchXml(inputs.pmcPubmedPmids);
    const got = pmcRecords(inputs.pmcUids, parsePmcSummaries(inputs.pmcSummary), pubmed, parsePmcJats(inputs.pmcJatsXml));
    assert.deepEqual(json(got), expected.pmc,
      "PubMed Central reader output changed — run `npm run snapshot`, then verify the website agrees");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("PMC: a record keeps its PMCID as its key and carries the PMID of its PubMed twin", () => {
  const [twin] = expected.pmc;
  assert.equal(twin.src, "pmc");
  assert.equal(twin.pmid, "PMC13875383");
  assert.equal(twin.pubmedId, "43201880");
  assert.equal(twin.url, "https://pmc.ncbi.nlm.nih.gov/articles/PMC13875383/");
});

test("PMC: a record with a PubMed twin takes its title, abstract, headings and publication types from PubMed", () => {
  const [twin] = expected.pmc;
  assert.equal(twin.title, "Creative data collection in a museum setting.");
  assert.equal(twin.abstract, "A feasibility study.");
  assert.deepEqual(twin.mesh, ["Diet, Healthy", "Humans"]);
  assert.deepEqual(twin.pubtypes, ["Journal Article", "Retracted Publication"], "so a retraction is flagged on the PMC record too");
});

test("PMC: a record PMC holds on its own is read from the summary and PMC's XML, with no headings and no PMID", () => {
  const alone = expected.pmc[1];
  assert.equal(alone.pmid, "PMC12701459");
  assert.equal(alone.pubmedId, undefined);
  assert.equal(alone.title, "79 Exploring Inuit youth experiences in an urban setting through photovoice.", "markup stripped, spaces squeezed");
  assert.equal(alone.authors.length, 5, "every author, as PubMed records have: an export can only hold what the record carries");
  assert.equal(alone.year, "2025");
  assert.equal(alone.journal, "Paediatrics & Child Health");
  assert.equal(alone.abstract, "First part. Second part.", "section titles are left out and paragraphs joined");
  assert.deepEqual(alone.mesh, []);
});

test("PMC: a record whose PMID PubMed did not return is read from PMC's XML instead of being listed bare", () => {
  const orphan = expected.pmc[2];
  assert.equal(orphan.pmid, "PMC13877317");
  assert.equal(orphan.pubmedId, "41000001", "the PMID is still reported");
  assert.equal(orphan.abstract, "Las prácticas comunitarias permanecen escasamente comprendidas.",
    "the ordinary abstract, not the graphical one before it, the translated one after it, or the body");
  assert.deepEqual(orphan.keywords, ["Plantas Medicinales", "Salud Bucal", "Medicinal Plants", "Oral Health"]);
  assert.equal(orphan.journal, "Salud Colect", "the abbreviation when the summary has no full journal name");
  assert.equal(orphan.year, "2026", "from the electronic date when there is no publication date");
});

test("PMC: a number PMC has no record for is left out, not listed as Untitled", () => {
  assert.equal(expected.pmc.length, 3);
});

// Spot-assertions on the awkward cases the payloads deliberately include, so a
// regression names the specific behavior rather than just diffing a big object.
test("PubMed: markup is stripped from the title", () => {
  assert.equal(expected.pubmed["30567716"].title, "Attachment and burnout in clinicians.");
});

test("PubMed: a MedlineDate (no <Year>) still yields a 4-digit year", () => {
  assert.equal(expected.pubmed["22486677"].year, "1998");
});

test("PubMed: every author is kept, and duplicate MeSH headings are de-duplicated", () => {
  assert.equal(expected.pubmed["30567716"].authors.length, 5);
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
  assert.equal(book.authors.length, 5);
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

test("PubMed: an author that is a group is read from CollectiveName, not dropped", () => {
  assert.ok(Object.values(expected.pubmed).some((r: any) => r.authors.includes("A Study Group")));
});
