// One export, ready to save: the file's text, its name and type, and what
// deduplication removed.
//
// PURE, and used from two places so they cannot drift: the
// reviewseed_export_records tool, and the panel's export bar, which builds the
// file in the browser from the records already on screen and so needs no
// server call. The formats themselves live in export.ts, which is shared with
// the website; this file is MCP-only.
import { isEtAl } from "./author-names.js";
import { dedupeRecords, toBibtex, toCsv, toRis, type ExportRecord } from "./export.js";
import type { Source } from "./types.js";

export type ExportFormat = "ris" | "bibtex" | "csv";

export interface ExportFile {
  format: ExportFormat;
  filename: string;
  mimeType: string;
  content: string;
  exported: number;
  duplicatesRemoved: number;
  /** Ids dropped as duplicates, so the count can be audited */
  removedIds: string[];
  dedupeNote: string;
  /** Set when records arrived with shortened author lists, so the file lacks some authors */
  authorsNote?: string;
}

const FILE: Record<ExportFormat, { extension: string; mimeType: string }> = {
  ris: { extension: "ris", mimeType: "application/x-research-info-systems" },
  // .bib, not .bibtex: it is the extension reference managers look for
  bibtex: { extension: "bib", mimeType: "application/x-bibtex" },
  csv: { extension: "csv", mimeType: "text/csv" },
};

export function buildExportFile(format: ExportFormat, records: ExportRecord[], source?: Source, dedupe = true): ExportFile {
  const d = dedupe
    ? dedupeRecords(records)
    : { records, removed: 0, removedIds: [], note: "Deduplication skipped at the caller's request." };
  const content = format === "bibtex" ? toBibtex(d.records, source)
    : format === "csv" ? toCsv(d.records, source)
    : toRis(d.records, source);
  const cut = d.records.filter(r => r.authors?.some(isEtAl)).map(r => r.pmid);
  return {
    format,
    filename: `reviewseed-records.${FILE[format].extension}`,
    mimeType: FILE[format].mimeType,
    content,
    exported: d.records.length,
    duplicatesRemoved: d.removed,
    removedIds: d.removedIds,
    dedupeNote: d.note,
    ...(cut.length ? {
      authorsNote: `The author list is incomplete for ${cut.length} record${cut.length === 1 ? "" : "s"}, which came with a shortened list ending in "et al.": ` +
        `${cut.slice(0, 10).join(", ")}${cut.length > 10 ? `, and ${cut.length - 10} more` : ""}.`,
    } : {}),
  };
}
