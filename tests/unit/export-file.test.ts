import { test } from "node:test";
import assert from "node:assert/strict";
import { buildExportFile } from "../../server/export-file.js";
import type { ExportRecord } from "../../server/export.js";

const RECORDS: ExportRecord[] = [
  { src: "pubmed", pmid: "1", doi: "10.1/a", title: "First", authors: ["Doe J"], year: "2024", journal: "J" },
  { src: "pubmed", pmid: "2", doi: "", title: "Second", authors: [], year: "2023", journal: "J" },
  { src: "pubmed", pmid: "3", doi: "10.1/A", title: "First again", authors: [], year: "2024", journal: "J" },
];

test("each format gets the file name and type a reference manager expects", () => {
  assert.deepEqual(
    (["ris", "bibtex", "csv"] as const).map(f => { const x = buildExportFile(f, RECORDS); return [x.filename, x.mimeType]; }),
    [
      ["reviewseed-records.ris", "application/x-research-info-systems"],
      ["reviewseed-records.bib", "application/x-bibtex"],
      ["reviewseed-records.csv", "text/csv"],
    ],
  );
});

test("the file is deduplicated, and says what it dropped", () => {
  const file = buildExportFile("ris", RECORDS);
  assert.equal(file.exported, 2);
  assert.equal(file.duplicatesRemoved, 1);
  assert.deepEqual(file.removedIds, ["3"]);
  assert.ok(file.content.startsWith("TY  - JOUR\r\n"), "RIS must open with a TY tag and use CRLF");
  assert.equal(file.content.match(/^TY {2}- /gm)?.length, 2);
});

test("deduplication can be switched off", () => {
  const file = buildExportFile("csv", RECORDS, "pubmed", false);
  assert.equal(file.exported, 3);
  assert.equal(file.duplicatesRemoved, 0);
  assert.match(file.dedupeNote, /skipped/);
});

test("a record with a shortened author list is reported, and et al. is not exported as an author", () => {
  const cut: ExportRecord = { src: "pubmed", pmid: "4", title: "Cut", authors: ["Doe J", "Roe A", "Poe P", "et al."] };
  const ris = buildExportFile("ris", [...RECORDS, cut]);
  assert.match(ris.authorsNote ?? "", /incomplete for 1 record, .*: 4\.$/);
  assert.equal(ris.content.match(/^AU {2}- /gm)?.length, 4);
  assert.ok(!ris.content.includes("et al"));
  assert.ok(buildExportFile("bibtex", [cut]).content.includes("author = {Doe, J and Roe, A and Poe, P and others}"));
  assert.equal(buildExportFile("ris", RECORDS).authorsNote, undefined);
});
