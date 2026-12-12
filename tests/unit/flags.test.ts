import { test } from "node:test";
import assert from "node:assert/strict";
import { flagCoverageNote, isPulled, pulledSummary, recordFlags, withFlags } from "../../server/flags.js";
import type { Article } from "../../server/types.js";

const article = (over: Partial<Article> = {}): Article => ({
  src: "pubmed", pmid: "1", doi: "", title: "A study", authors: [], year: "", journal: "",
  keywords: [], mesh: [], eric: [], abstract: "", pubtypes: ["Journal Article"], url: "", ...over,
});
const kinds = (a: Partial<Article>) => recordFlags(a).map(f => f.kind);

test("an ordinary record has no flags", () => {
  assert.deepEqual(recordFlags(article()), []);
  assert.deepEqual(recordFlags({}), []);
});

test("PubMed's publication types flag a retracted paper, a retraction notice and a concern notice", () => {
  assert.deepEqual(kinds(article({ pubtypes: ["Journal Article", "Retracted Publication"] })), ["retracted"]);
  assert.deepEqual(kinds(article({ pubtypes: ["retraction of publication"] })), ["retraction-notice"]);
  assert.deepEqual(kinds(article({ pubtypes: ["Expression of Concern"] })), ["concern-notice"]);
});

test("only a pulled record counts as pulled; a notice about another paper does not", () => {
  assert.equal(isPulled(article({ pubtypes: ["Retracted Publication"] })), true);
  assert.equal(isPulled(article({ pubtypes: ["Retraction of Publication"] })), false);
  assert.equal(recordFlags(article({ pubtypes: ["Retraction of Publication"] }))[0].tone, "warn");
});

test("a stamp at the start of the title flags a record that has no publication types", () => {
  assert.deepEqual(kinds({ title: "RETRACTED: A trial of something", pubtypes: [] }), ["retracted"]);
  assert.deepEqual(kinds({ title: "RETRACTED ARTICLE: A trial of something" }), ["retracted"]);
  assert.deepEqual(kinds({ title: "[Retracted] A trial of something" }), ["retracted"]);
  assert.deepEqual(kinds({ title: "WITHDRAWN: Interventions for something" }), ["withdrawn"]);
});

test("REGRESSION: the word inside a title is not a stamp", () => {
  assert.deepEqual(kinds({ title: "Retracted publications in nursing: a bibliometric study" }), []);
  assert.deepEqual(kinds({ title: "Withdrawn behaviour in preschool children" }), []);
  assert.deepEqual(kinds({ title: "Why are papers retracted: a survey" }), []);
});

test("a record flagged twice over is flagged once, worst first", () => {
  const a = article({ title: "RETRACTED: A study", pubtypes: ["Retraction of Publication", "Retracted Publication"] });
  assert.deepEqual(kinds(a), ["retracted", "retraction-notice"]);
});

test("the summary counts pulled records only", () => {
  const pulled = article({ pubtypes: ["Retracted Publication"] });
  const notice = article({ pubtypes: ["Retraction of Publication"] });
  assert.equal(pulledSummary([article(), notice]), "");
  assert.equal(pulledSummary([pulled, notice]), "1 record is retracted or withdrawn.");
  assert.equal(pulledSummary([pulled, pulled]), "2 records are retracted or withdrawn.");
});

test("a result with nothing flagged is returned untouched", () => {
  const r = { articles: [article(), article({ pmid: "2" })], total: 2 };
  assert.equal(withFlags(r), r);
});

test("a flagged result marks only the flagged records and says how many are pulled", () => {
  const r = withFlags({ articles: [article(), article({ pmid: "2", pubtypes: ["Retracted Publication"] })], total: 2 }) as any;
  assert.equal(r.flaggedSummary, "1 record is retracted or withdrawn.");
  assert.equal("flags" in r.articles[0], false);
  assert.deepEqual(r.articles[1].flags.map((f: any) => [f.kind, f.label]), [["retracted", "Retracted"]]);
  assert.equal(r.total, 2);
});

test("a result holding only a notice marks it but has no pulled summary", () => {
  const r = withFlags({ articles: [article({ pubtypes: ["Retraction of Publication"] })] }) as any;
  assert.equal("flaggedSummary" in r, false);
  assert.equal(r.articles[0].flags[0].kind, "retraction-notice");
});

test("sources whose records cannot be checked say so; PubMed, which is checked, says nothing", () => {
  assert.equal(flagCoverageNote("pubmed"), null);
  assert.match(flagCoverageNote("eric") ?? "", /not checked for ERIC/);
  assert.match(flagCoverageNote("trials") ?? "", /not checked for ClinicalTrials\.gov/);
});
