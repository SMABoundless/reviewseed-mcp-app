// ReviewSeed — MCP App UI
// Visual language ported verbatim from reviewseed.library.northwestern.edu
// (index.html's T.light/T.dark tokens, SeedMark logo, Fraunces/Inter/JetBrains
// Mono type system) so this app and the website read as one product.
// Network calls route through the MCP server via app.callServerTool(); query
// assembly (pure, no I/O) is shared with the server from ../server/query.ts
// so the live preview here and the headless reviewseed_assemble_query tool
// never drift.
import { App } from "@modelcontextprotocol/ext-apps";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { buildBooleanQuery, buildFrameworkQuery, FRAMEWORKS, sourceQueries, type Pool } from "../server/query.js";
import { PMC_COVERAGE_NOTE } from "../server/pmc-syntax.js";
import type { SearchLogEntry, TermOrigin, TermSources } from "../server/protocol.js";
import type { Article, Source, VocabRow } from "../server/types.js";
import { isSlowLookup, SLOW_LOOKUP_MS, SLOW_LOOKUP_NOTICE } from "../server/mesh.js";
import { unmatchedSummary, type LookupResult, type UnmatchedReport } from "../server/lookup.js";
import { buildExportFile, type ExportFile, type ExportFormat } from "../server/export-file.js";
import { flagCoverageNote, isPulled, pulledSummary, recordFlags } from "../server/flags.js";
import type { SnowballReport, SnowballResult } from "../server/snowball-run.js";
import { citationsInWords, seedNumbers } from "../server/snowball.js";
import { fullTextTermsIn, type PassageFacts } from "../server/passages.js";
import { copyText } from "./copy.js";
import { foldKey, recallFold, rememberFold, startsOpen } from "./fold-state.js";
import { NO_RESULTS, summarize, type PanelSummary } from "./fold-summary.js";

const mcpApp = new App({ name: "ReviewSeed", version: "2.0.0-beta.4" });

// ── Theme — ported verbatim from the website's T.light / T.dark ───────────────
interface Theme {
  bg: string; surface: string; ink: string; ink2: string; ink3: string;
  line: string; lineStrong: string;
  accent: string; accentSoft: string;
  mesh: string; meshSoft: string;
  kw: string; kwSoft: string;
  chipBg: string; error: string; errorBg: string;
  adv: string; advSoft: string;
  eric: string; ericSoft: string;
  ct: string; ctSoft: string;
  queryBoxBg: string; queryBoxFg: string;
}
const T: { light: Theme; dark: Theme } = {
  light: {
    bg: "#f8f6f1", surface: "#ffffff", ink: "#14110d", ink2: "#4a4640", ink3: "#6f6a65",
    line: "#e4dfd4", lineStrong: "#c9c3b4",
    accent: "#1e5280", accentSoft: "#e4edf7",
    mesh: "#284e6e", meshSoft: "#e2eaf3",
    kw: "#3a5e2e", kwSoft: "#e8f0e3",
    chipBg: "#f0ece2", error: "#a03030", errorBg: "#fbe9e6",
    adv: "#4a3270", advSoft: "#ede8f5",
    eric: "#0e6660", ericSoft: "#e0efed",
    ct: "#8a5220", ctSoft: "#f5ead9",
    queryBoxBg: "#14110d", queryBoxFg: "#f3efe6",
  },
  dark: {
    bg: "#17150f", surface: "#1f1c15", ink: "#f3efe6", ink2: "#b7b1a1", ink3: "#928b80",
    line: "#2e2a20", lineStrong: "#443f31",
    accent: "#6aa3d4", accentSoft: "#1a2535",
    mesh: "#7aaac4", meshSoft: "#1a2530",
    kw: "#b6d19a", kwSoft: "#1f2419",
    chipBg: "#26231b", error: "#e07d68", errorBg: "#2e1e18",
    adv: "#b09fda", advSoft: "#221c32",
    eric: "#82c7be", ericSoft: "#132320",
    ct: "#dfa96b", ctSoft: "#2a2013",
    queryBoxBg: "#0d0b07", queryBoxFg: "#f3efe6",
  },
};

const SERIF = `"Fraunces", "Times New Roman", Georgia, serif`;
const SANS  = `"Inter", -apple-system, BlinkMacSystemFont, system-ui, sans-serif`;
const MONO  = `"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace`;

const KW_FIELDS = [
  { label: "Title/Abstract", tag: "tiab" },
  { label: "Title",          tag: "ti"   },
  { label: "Abstract",       tag: "ab"   },
  { label: "All Fields",     tag: "all"  },
  // Full text. Only PubMed Central can search it, so the choice is offered
  // there; the other sources search such a keyword as title/abstract.
  { label: "Full text",      tag: "body" },
];
const SOURCE_LABEL: Record<Source, string> = { pubmed: "PubMed", pmc: "PubMed Central", eric: "ERIC", trials: "ClinicalTrials.gov" };

// Flips to true once an in-flight NLM lookup passes SLOW_LOOKUP_MS, back to
// false when it settles, so the copy can name the slow service instead of
// spinning mutely. Same threshold and wording as the website (both pinned in
// tests/fixtures/shared-surface.json) — see the 2026-07-29 incident note in
// server/mesh.ts. The tools also return `notice` on a slow result so the model
// can explain the wait; this covers the wait itself.
function useSlowNotice(active: boolean): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!active) { setSlow(false); return; }
    const started = Date.now();
    const t = setTimeout(() => setSlow(isSlowLookup(started, Date.now())), SLOW_LOOKUP_MS);
    return () => clearTimeout(t);
  }, [active]);
  return slow;
}
const SOURCE_HOME: Record<Source, string> = {
  pubmed: "https://pubmed.ncbi.nlm.nih.gov/?term=",
  pmc: "https://pmc.ncbi.nlm.nih.gov/search/?term=",
  eric: "https://eric.ed.gov/?q=",
  trials: "https://clinicaltrials.gov/search?term=",
};
type Mode = "search" | "advanced" | "paste" | "vocab";
type Tab = "harvest" | "boolean" | "framework";

const GUIDE = [
  { heading: "01 — Pick a source and find records", body:
    `Switch between PubMed (biomedical literature), PMC (PubMed Central, the full text of about a quarter of PubMed), ClinicalTrials.gov (registry — a required step in Cochrane/PRISMA systematic reviews), and ERIC (education research) with the source switch.

PMC is the only source that searches inside articles. Tag a term [body] to find it anywhere in the full text, or [tiab] for title and abstract. Always tag: a term with no tag is also searched in reference lists. PMC adds to a PubMed search and does not replace one.

Search: type any query, results appear 10 at a time.
Advanced: build a field-specific query (Author, MeSH Terms, Publication Type for PubMed; Descriptor/Education Level for ERIC; Condition/Phase/Status for Trials), combining rows with AND/OR/NOT.
Paste: paste a reference list — PMIDs/DOIs (PubMed), PMCIDs (PMC), EJ/ED numbers (ERIC), or NCT ids (Trials) are most reliable; titles are a best-effort fallback.
MeSH / Thesaurus: a vocabulary explorer — search by heading OR synonym ("heart attack" finds Myocardial Infarction, with the cross-reference shown).` },
  { heading: "02 — Select records and harvest", body:
    `Each card shows title, authors, journal, year, and its MeSH headings / ERIC descriptors / keywords as clickable chips.

Select records by clicking a card, then Harvest from N selected — or click individual chips to harvest one term at a time. Click an author's name to pull up everything they've published.

Snowball (PubMed and PubMed Central): tick the records you trust and press Snowball from N. ReviewSeed lists the PubMed records they cite and the ones that cite them, the best-connected first, each saying which seeds it is linked to. Citation links come from OpenAlex; works with no PubMed record are left out. From a PubMed Central list the candidates are PubMed records too, and Back to the seeds returns to that list. The box above the list has a paragraph for your methods section.

Where it matched (PubMed Central): when a search has keywords in full text, each record has a Where it matched button. It reads that one article from PubMed Central and shows up to three passages for each full-text keyword, with the part of the article each is in. PubMed Central gives out the text only when the publisher allows it; otherwise the box says so, with a link to the article.` },
  { heading: "03 — Explore the vocabulary directly", body:
    `In the MeSH/Thesaurus tab, expand any result for its scope note (MeSH), entry terms / Use-For synonyms (addable as keywords), and broader/narrower headings you can click to walk the hierarchy — without leaving the tab. The MeSH pool is shared between PubMed and Trials.` },
  { heading: "04 — Build your search string", body:
    `Boolean: click terms to include them; three operators control keyword/vocab/join logic.
Framework: pick from ten established frameworks (PICO, PICOS, PECO, SPICE, CIMO, SPIDER, PICo, PCC, ECLIPSE, PIRD) or Custom, then drag terms into concept buckets. Both emit syntax for whichever source is active — PubMed bracket tags, ERIC field prefixes, or ClinicalTrials.gov AREA[...] operators.` },
];

// ── Types ──────────────────────────────────────────────────────────────────────
const LOOKUP_FAILED = "The lookup failed. Check your connection and try again.";
interface VocabDetailsState {
  label: string; vocab: "mesh" | "eric"; loading: boolean;
  scopeNote?: string; terms?: string[]; bt?: string[]; nt?: string[]; error?: string;
}
interface AdvRow { field: string; value: string; op: "AND" | "OR" | "NOT" }
interface AdvField { label: string; tag: string }
interface CustomBucket { key: string; label: string }
type BucketMap = Record<string, string[]>;
// Pool-chip "≈" synonyms panel — distinct from VocabDetailsState (the
// Vocabulary Explorer tab's row details): this one lives on pool chips
// themselves (Harvest tab), has no scope note, and its broader/narrower
// entries add directly to the pool rather than re-centering a search.
interface SynPanelState {
  term: string; vocab: "mesh" | "eric"; loading: boolean;
  terms?: string[]; bt?: string[]; nt?: string[]; error?: string;
}

// A citation lookup ticks what it found, ready to harvest — except records that
// are retracted or withdrawn, which a reviewer should choose on purpose. They
// stay on the list with their badge and can be ticked by hand.
const tickFound = (articles: Article[]): Set<string> => new Set(articles.filter(a => !isPulled(a)).map(a => a.pmid));

// ── MCP server call helper ─────────────────────────────────────────────────────
async function callTool<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const result = await mcpApp.callServerTool({ name, arguments: args });
  const text = result.content?.find((c: { type: string }) => c.type === "text") as { text: string } | undefined;
  if (!text) throw new Error(`No text content in ${name} response`);
  return JSON.parse(text.text) as T;
}

// ── SeedMark — the ReviewSeed logo, ported verbatim ────────────────────────────
function SeedMark({ size = 22, color = "currentColor" }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 56 56" role="img" aria-label="ReviewSeed" style={{ display: "block", flexShrink: 0 }}>
      <defs>
        <mask id="reviewseed-ribs-mcp">
          <rect width={56} height={56} fill="white" />
          <path d="M 28 9 L 28 47" stroke="black" strokeWidth={1.4} strokeLinecap="round" />
          <path d="M 24 12 C 23 19, 23 37, 25 45" stroke="black" strokeWidth={1.2} fill="none" strokeLinecap="round" />
          <path d="M 32 12 C 33 19, 33 37, 31 45" stroke="black" strokeWidth={1.2} fill="none" strokeLinecap="round" />
        </mask>
      </defs>
      <path d="M 28 6 C 22 7, 17 14, 17 28 C 17 40, 21 50, 28 50 C 35 50, 39 40, 39 28 C 39 14, 34 7, 28 6 Z" fill={color} mask="url(#reviewseed-ribs-mcp)" />
    </svg>
  );
}

// ── Style helpers — ported verbatim from the website ───────────────────────────
const tbBtn = (c: Theme) => ({ padding: "6px 14px", border: `1px solid ${c.line}`, background: c.surface, borderRadius: 4, fontSize: 12, color: c.ink2, cursor: "pointer", fontFamily: SANS, display: "inline-flex", alignItems: "center", gap: 6, letterSpacing: 0.2 } as const);
const inputStyle = (c: Theme) => ({ width: "100%", padding: "10px 12px", background: c.surface, border: `1px solid ${c.line}`, borderRadius: 4, fontSize: 13, color: c.ink, fontFamily: SANS, boxSizing: "border-box" as const });
const primaryBtn = (c: Theme, disabled: boolean) => ({ padding: "10px 16px", background: c.accent, color: "#fff", border: "none", borderRadius: 4, fontSize: 12.5, fontWeight: 500, letterSpacing: 0.3, cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.45 : 1, fontFamily: SANS } as const);
const unmatchedOf = (r: Partial<UnmatchedReport>): UnmatchedReport | null =>
  r.unmatched?.length ? { unmatched: r.unmatched, unmatchedMore: r.unmatchedMore, unchecked: r.unchecked } : null;
// Which pasted references produced no record. A status, not an error: the
// lookup worked, and the records it did find are listed below as usual.
function UnmatchedNotice({ c, report }: { c: Theme; report: UnmatchedReport }) {
  return (
    <div role="status" style={{ marginTop: 10, padding: "10px 12px", background: c.chipBg, border: `1px solid ${c.line}`, borderRadius: 3, fontSize: 12, color: c.ink2 }}>
      <div style={{ fontWeight: 600, color: c.ink }}>{unmatchedSummary(report)}</div>
      <ul style={{ margin: "6px 0 0", padding: 0, listStyle: "none" }}>
        {report.unmatched.map(u => (
          <li key={`${u.reason}:${u.text}`} style={{ marginTop: 4, lineHeight: 1.45 }}>
            <span style={{ fontFamily: MONO, fontSize: 11.5, color: c.ink, wordBreak: "break-word" }}>{u.text}</span>
            <span style={{ display: "block", color: c.ink3, fontSize: 11.5 }}>{u.message}</span>
          </li>
        ))}
      </ul>
      {report.unmatchedMore ? <div style={{ marginTop: 6, color: c.ink3, fontSize: 11.5 }}>…and {report.unmatchedMore} more.</div> : null}
    </div>
  );
}

// Where the full-text keywords matched in one PubMed Central article, under
// its card: for each keyword how often, and the first few passages
type PassageView = (PassageFacts & { pmcid: string; url: string; note: string }) | { error: string };
function PassagesBox({ c, view }: { c: Theme; view: PassageView | "loading" }) {
  const small = { fontSize: 11.5, color: c.ink3, lineHeight: 1.5 } as const;
  const box = { marginTop: 8, padding: "8px 10px", background: c.chipBg, border: `1px solid ${c.line}`, borderRadius: 3, fontSize: 12, color: c.ink2, cursor: "default" } as const;
  if (view === "loading") return <div role="status" style={{ ...box, ...small }}>Reading the article in PubMed Central…</div>;
  if ("error" in view) return <div role="status" style={{ ...box, color: c.error }}>{view.error}</div>;
  return (
    <div role="status" className="rs-passages" style={box} onClick={e => e.stopPropagation()}>
      {view.status === "ok" && view.terms.map(term => {
        const these = view.passages.filter(p => p.term === term);
        const n = view.counts[term] ?? 0;
        if (n === 0) return null;
        return (
          <div key={term} style={{ marginBottom: 6 }}>
            <div style={{ fontWeight: 600, color: c.ink }}>"{term}" <span style={{ fontWeight: 400, color: c.ink3 }}>· {n.toLocaleString("en-US")} time{n === 1 ? "" : "s"}{n > these.length ? `; the first ${these.length} shown` : ""}</span></div>
            {these.map((p, i) => (
              <div key={i} style={{ marginTop: 4, lineHeight: 1.5 }}>
                {p.section && <span style={{ fontSize: 10.5, fontWeight: 600, letterSpacing: 0.4, textTransform: "uppercase", color: c.ink3, marginRight: 6 }}>{p.section}</span>}
                <span>{p.before}</span><strong style={{ color: c.ink, background: c.accentSoft }}>{p.match}</strong><span>{p.after}</span>
              </div>
            ))}
          </div>
        );
      })}
      {view.note && <div style={{ ...small, marginTop: 4 }}>{view.note}</div>}
      <div style={{ ...small, marginTop: 4 }}><a href={view.url} target="_blank" rel="noreferrer" style={{ color: c.accent }}>Open {view.pmcid} in PubMed Central</a></div>
    </div>
  );
}

// What a snowballing found, above the list of candidates: the seeds by
// number (the numbers the records below refer to), what was left out, and a
// paragraph for a review's methods section.
function SnowballNotice({ c, report, onBack }: { c: Theme; report: SnowballReport; onBack: (() => void) | null }) {
  const [copyState, copy] = useCopy();
  const cut = report.seeds.filter(s => s.cut);
  const small = { fontSize: 11.5, color: c.ink3, lineHeight: 1.5 } as const;
  return (
    <div role="status" style={{ marginBottom: 12, padding: "10px 12px", background: c.chipBg, border: `1px solid ${c.line}`, borderRadius: 3, fontSize: 12, color: c.ink2 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
        <div style={{ fontWeight: 600, color: c.ink }}>{report.summary}</div>
        {onBack && <button type="button" onClick={onBack} style={{ ...tbBtn(c), padding: "3px 10px", fontSize: 11.5 }}>← Back to the seeds</button>}
      </div>
      {report.shown < report.kept && <div style={{ ...small, marginTop: 4 }}>Showing the {report.shown} best-connected of {report.kept.toLocaleString("en-US")}.</div>}
      <ol style={{ margin: "8px 0 0", paddingLeft: 22 }}>
        {report.seeds.map(s => (
          <li key={s.pmid} style={{ marginTop: 2, lineHeight: 1.45 }}>
            {s.found
              ? <><span style={{ color: c.ink }}>{s.title || "Untitled"}</span><span style={{ color: c.ink3 }}>{s.year ? ` (${s.year})` : ""} · {s.pmid}</span></>
              : <span style={{ color: c.error }}>{/^PMC/.test(s.pmid) ? s.pmid : `PMID ${s.pmid}`}: OpenAlex has no record, so it was not snowballed.</span>}
          </li>
        ))}
      </ol>
      {cut.length > 0 && (
        <div style={{ ...small, marginTop: 6 }}>
          S{seedNumbers(cut.map(s => s.n)).slice(1)} {cut.length === 1 ? "has" : "have"} more than {report.citationsPerSeed.toLocaleString("en-US")} citing records; only the {report.citationsPerSeed.toLocaleString("en-US")} {report.citingOrder === "newest" ? "newest" : "most cited"} were read.
        </div>
      )}
      {report.notReturnedByPubmed > 0 && <div style={{ ...small, marginTop: 6 }}>PubMed returned nothing for {report.notReturnedByPubmed} of the candidates, so {report.notReturnedByPubmed === 1 ? "it is" : "they are"} not listed.</div>}
      <details style={{ marginTop: 8 }}>
        <summary style={{ cursor: "pointer", color: c.accent, fontSize: 12 }}>For your methods section</summary>
        <p style={{ margin: "6px 0", lineHeight: 1.55, color: c.ink2 }}>{report.methods}</p>
        <button type="button" onClick={() => copy(report.methods)} style={{ ...tbBtn(c), padding: "3px 10px", fontSize: 11.5 }}>
          {copyState === "copied" ? "✓ Copied" : copyState === "failed" ? "Couldn't copy — select the text" : "Copy paragraph"}
        </button>
        <p style={{ ...small, margin: "8px 0 0", lineHeight: 1.5 }}>To cite OpenAlex: {report.reference}</p>
      </details>
    </div>
  );
}

function SectionLabel({ c, children }: { c: Theme; children: React.ReactNode }) {
  return <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: 1.4, textTransform: "uppercase", color: c.ink3, fontFamily: SANS }}>{children}</div>;
}
function segmented<T extends string>(c: Theme, value: T, onChange: (v: T) => void, opts: Array<{ k: T; l: string }>) {
  return (
    <div role="group" style={{ display: "flex", border: `1px solid ${c.line}`, borderRadius: 3, overflow: "hidden" }}>
      {opts.map(o => (
        <button key={o.k} onClick={() => onChange(o.k)} aria-pressed={value === o.k}
          style={{ padding: "4px 12px", background: value === o.k ? c.ink : "transparent", color: value === o.k ? c.surface : c.ink2, border: "none", fontSize: 11, cursor: "pointer", fontFamily: SANS, letterSpacing: 0.3, fontWeight: value === o.k ? 500 : 400 }}>
          {o.l}
        </button>
      ))}
    </div>
  );
}

// ── Chip — matches the site's PoolChip: flat, radius 3, no border ─────────────
type ChipType = "keyword" | "mesh" | "eric" | "query";
function chipColors(c: Theme, type: ChipType, selected: boolean | undefined) {
  const [fg, bg] = type === "mesh" ? [c.mesh, c.meshSoft] : type === "eric" ? [c.eric, c.ericSoft] : type === "query" ? [c.adv, c.advSoft] : [c.kw, c.kwSoft];
  return selected ? { background: fg, color: "#fff" } : { background: bg, color: fg };
}
interface ChipProps {
  c: Theme; term: string; type: ChipType; selected?: boolean; onClick?: () => void;
  draggable?: boolean; onDragStart?: (e: React.DragEvent) => void;
  field?: string; onFieldChange?: (term: string, field: string) => void; onRemove?: (term: string) => void;
  onDetails?: () => void; detailsOpen?: boolean;
  /** Offer the full-text field: true only where the source can search full text */
  fullText?: boolean;
}
function Chip({ c, term, type, selected, onClick, draggable, onDragStart, field, onFieldChange, onRemove, onDetails, detailsOpen, fullText }: ChipProps) {
  const colors = chipColors(c, type, selected);
  const handleKey = (e: React.KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onClick?.(); } };
  const border = `1px solid ${colors.color}40`;
  return (
    <span draggable={draggable} onDragStart={onDragStart}
      role={onClick ? "checkbox" : undefined} aria-checked={onClick ? !!selected : undefined}
      aria-label={`${term} (${type})`} tabIndex={onClick ? 0 : undefined} onKeyDown={onClick ? handleKey : undefined}
      style={{ display: "inline-flex", alignItems: "center", margin: 3, borderRadius: 3, fontSize: 11, fontFamily: SANS, ...colors, userSelect: "none", overflow: "hidden" }}>
      <span onClick={onClick} style={{ padding: "3px 3px 3px 9px", cursor: onClick ? "pointer" : "default", lineHeight: 1.35 }}>{term}</span>
      {type === "keyword" && onFieldChange && (
        <select value={field || "tiab"} aria-label={`Search field for ${term}`}
          onChange={e => { e.stopPropagation(); onFieldChange(term, e.target.value); }} onClick={e => e.stopPropagation()}
          style={{ fontSize: 10, fontFamily: MONO, color: colors.color, background: "transparent", border: "none", borderLeft: border, marginLeft: 2, padding: "0 4px", cursor: "pointer", outline: "none" }}>
          {/* A keyword already marked full text keeps showing it on another source, so the choice is never hidden */}
          {KW_FIELDS.filter(f => f.tag !== "body" || fullText || field === "body").map(f => <option key={f.tag} value={f.tag}>{f.tag === "body" ? "full text" : f.tag}</option>)}
        </select>
      )}
      {onDetails && (
        <button onClick={e => { e.stopPropagation(); onDetails(); }} aria-expanded={detailsOpen}
          aria-pressed={detailsOpen}
          title={`NLM entry terms — synonyms of "${term}"`}
          aria-label={`${detailsOpen ? "Hide" : "Show"} synonyms of ${term}`}
          style={{ background: detailsOpen ? colors.color : "none", border: "none", borderLeft: border, color: detailsOpen ? colors.background : "inherit", padding: "0 6px", cursor: "pointer", fontSize: 11, fontFamily: MONO }}>
          ≈
        </button>
      )}
      {onRemove && (
        <button onClick={e => { e.stopPropagation(); onRemove(term); }} aria-label={`Remove ${term}`}
          style={{ padding: "0 6px", cursor: "pointer", background: "none", border: "none", borderLeft: border, color: "inherit", fontSize: 12, lineHeight: 1, opacity: 0.75 }}>×</button>
      )}
    </span>
  );
}

// ── Fold strip — the line at the top of the panel. Clicking it anywhere folds
// the panel to this one line, or opens it again. Folded, it says which source,
// what was asked, the headline result and the pool size, so panels in a long
// conversation can be told apart without opening them. Open, the panel below
// says all that itself, so the strip keeps only its label and title. Same
// behaviour as the OpenAlex MCP app's FoldStrip.
const BODY_ID = "reviewseed-body";
const stripStyle = (c: Theme): React.CSSProperties => ({
  display: "flex", alignItems: "baseline", gap: 10, width: "100%", padding: "8px 12px", background: c.surface,
  border: `1px solid ${c.line}`, borderRadius: 4, color: c.ink, fontFamily: SANS, fontSize: 12.5, textAlign: "left",
});
const stripLabelStyle = (c: Theme): React.CSSProperties => ({
  flex: "0 0 auto", padding: "2px 6px", background: c.accentSoft, color: c.accent, borderRadius: 3,
  fontFamily: MONO, fontSize: 11, fontWeight: 500, letterSpacing: 0.5, textTransform: "uppercase",
});
const stripTitleStyle = (c: Theme): React.CSSProperties => ({
  fontFamily: SERIF, fontSize: 14, fontWeight: 500, color: c.ink, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
});
function FoldStrip({ c, summary, open, onToggle, buttonRef }: { c: Theme; summary: PanelSummary; open: boolean; onToggle: () => void; buttonRef?: React.Ref<HTMLButtonElement> }) {
  return (
    <button type="button" ref={buttonRef} onClick={onToggle} aria-expanded={open} aria-controls={BODY_ID} style={{ ...stripStyle(c), cursor: "pointer" }}>
      <span aria-hidden="true" style={{ flex: "0 0 auto", color: c.ink3, fontSize: 11, width: 10 }}>{open ? "▾" : "▸"}</span>
      <span style={stripLabelStyle(c)}>{summary.label}</span>
      <span style={{ flex: "1 1 auto", minWidth: 0, display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "2px 10px" }}>
        <span style={stripTitleStyle(c)} title={summary.title}>{summary.title}</span>
        {!open && summary.facts.length > 0 && (
          <span style={{ color: c.ink2, fontVariantNumeric: "tabular-nums" }}>{summary.facts.join(" · ")}</span>
        )}
        {!open && summary.alerts.map(a => (
          <span key={a.text} style={{ padding: "1px 6px", borderRadius: 3, fontSize: 11, fontWeight: 500, background: a.tone === "bad" ? c.errorBg : c.ctSoft, color: a.tone === "bad" ? c.error : c.ct }}>{a.text}</span>
        ))}
      </span>
      {/* The button's expanded state already tells a screen reader this */}
      <span aria-hidden="true" style={{ flex: "0 0 auto", color: c.accent, fontSize: 11.5, fontWeight: 500 }}>{open ? "Hide" : "Show"}</span>
    </button>
  );
}
/** The same strip before the host has said which tool call made this panel. */
function FoldStripStatic({ c, title }: { c: Theme; title: string }) {
  return (
    <div role="status" aria-busy="true" style={stripStyle(c)}>
      <span style={stripLabelStyle(c)}>ReviewSeed</span>
      <span style={stripTitleStyle(c)}>{title}</span>
    </div>
  );
}

// ── Export bar — saves the ticked records as a file a screening tool or
// reference manager accepts. The file is built here, from the records already
// on screen, by the same code the reviewseed_export_records tool runs, then
// handed to the host to save. A host may refuse the download; the file's text
// is then offered to copy instead. Same behaviour as the OpenAlex MCP app's
// selection bar.
const EXPORT_FORMATS: { format: ExportFormat; label: string; title: string }[] = [
  { format: "ris", label: "RIS", title: "RIS: for Covidence, Rayyan, Zotero, EndNote or Mendeley" },
  { format: "bibtex", label: "BibTeX", title: "BibTeX: for LaTeX" },
  { format: "csv", label: "CSV", title: "CSV: for a spreadsheet" },
];
type ExportOutcome = { saved: boolean; label: string; file: ExportFile } | { error: string };
const plural = (n: number, one: string) => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;

/** Build the file and hand it to the host to save; the outcome says whether it could. */
async function saveExport(format: ExportFormat, label: string, records: Article[], source: Source): Promise<ExportOutcome> {
  try {
    const file = buildExportFile(format, records, source);
    let saved = false;
    try {
      const r = await mcpApp.downloadFile({
        contents: [{ type: "resource", resource: { uri: `file:///${file.filename}`, mimeType: file.mimeType, text: file.content } }],
      });
      saved = !r.isError;
    } catch { /* no download support: offer the text instead */ }
    return { saved, label, file };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "The file could not be made." };
  }
}

function ExportOutcomeNote({ c, outcome }: { c: Theme; outcome: ExportOutcome }) {
  const [copyState, copyFile] = useCopy();
  const note: React.CSSProperties = { marginTop: 8, padding: "8px 12px", borderRadius: 3, fontSize: 12, lineHeight: 1.5 };
  if ("error" in outcome) return <div role="alert" style={{ ...note, background: c.errorBg, color: c.error }}>The export failed: {outcome.error}</div>;
  return (
    <div role="status" style={{ ...note, background: c.accentSoft, color: c.ink }}>
      {outcome.saved
        ? <>Saved {plural(outcome.file.exported, "record")} as {outcome.label} (<code style={{ fontFamily: MONO }}>{outcome.file.filename}</code>).</>
        : <>The {outcome.label} file is ready ({plural(outcome.file.exported, "record")}) but could not be saved from here. Copy its text and paste it into a new file named <code style={{ fontFamily: MONO }}>{outcome.file.filename}</code>.{" "}
            <button type="button" onClick={() => copyFile(outcome.file.content)} style={{ ...tbBtn(c), padding: "3px 10px", marginLeft: 4 }}>
              {copyState === "copied" ? "Copied" : "Copy file text"}
            </button>
            {copyState === "failed" && <span style={{ color: c.error }}> Copying was blocked here too. Ask Claude to export these records instead.</span>}
          </>}
      {outcome.file.duplicatesRemoved > 0 && ` ${plural(outcome.file.duplicatesRemoved, "repeated record")} removed (${outcome.file.removedIds.join(", ")}).`}
      {outcome.file.authorsNote && ` ${outcome.file.authorsNote}`}
    </div>
  );
}

const exportBtn = (c: Theme, disabled: boolean): React.CSSProperties => ({ ...tbBtn(c), padding: "4px 10px", color: disabled ? c.ink3 : c.accent, borderColor: disabled ? c.line : c.accent, cursor: disabled ? "not-allowed" : "pointer", fontWeight: 500 });

function ExportBar({ c, records, source }: { c: Theme; records: Article[]; source: Source }) {
  const [working, setWorking] = useState<ExportFormat | null>(null);
  const [outcome, setOutcome] = useState<ExportOutcome | null>(null);
  const none = records.length === 0;

  const exportAs = async (format: ExportFormat, label: string) => {
    if (none || working) return;
    setWorking(format); setOutcome(null);
    setOutcome(await saveExport(format, label, records, source));
    setWorking(null);
  };

  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
        <span style={{ fontSize: 11, fontFamily: MONO, color: c.ink3, letterSpacing: 0.5, textTransform: "uppercase" }}>
          {none ? "Tick records to export" : `Export ${records.length} selected`}
        </span>
        {EXPORT_FORMATS.map(({ format, label, title }) => (
          <button key={format} type="button" title={title} aria-label={`Export the selected records as ${label}`}
            disabled={none || working != null} onClick={() => exportAs(format, label)} style={exportBtn(c, none || working != null)}>
            {working === format ? "Exporting…" : label}
          </button>
        ))}
      </div>
      {outcome && <ExportOutcomeNote c={c} outcome={outcome} />}
    </div>
  );
}

// ── What full text adds ──────────────────────────────────────────────────────
// What reviewseed_full_text_adds returns, as far as the panel reads it.
interface FullTextReport {
  summary: string;
  cautions: string[];
  methods: string;
  pmcQuery: string;
  pubmedQuery: string;
  listed: "added" | "not-in-pubmed";
  listNote?: string;
  total: number;
  articles: Article[];
  error?: string;
}
type FullTextArgs = Record<string, unknown>;
type ListBack = { articles: Article[]; total: number; selected: Set<string>; page: number };
type FullTextState = { report: FullTextReport; args: FullTextArgs; back: ListBack | null } | null;
// An export of every added record is fetched 200 at a time, and stops at 2,000:
// past that a reviewer should narrow the search, not screen a pile.
const FULL_TEXT_EXPORT_PAGE = 200;
const FULL_TEXT_EXPORT_MAX = 2000;

// Above the list of added records: the one-line result, what to weigh, an
// export of the whole list (not just the ticked page), and the paragraph and
// the two strings a write-up needs.
function FullTextNotice({ c, report, onBack, fetchAll }: {
  c: Theme;
  report: FullTextReport;
  onBack: (() => void) | null;
  fetchAll: (max: number, progress: (n: number) => void) => Promise<Article[]>;
}) {
  const [copyState, copy] = useCopy();
  const [working, setWorking] = useState<ExportFormat | null>(null);
  const [progress, setProgress] = useState(0);
  const [outcome, setOutcome] = useState<ExportOutcome | null>(null);
  const small = { fontSize: 11.5, color: c.ink3, lineHeight: 1.5 } as const;
  const n = Math.min(report.total, FULL_TEXT_EXPORT_MAX);
  const count = n.toLocaleString("en-US");

  const exportAll = async (format: ExportFormat, label: string) => {
    if (working) return;
    setWorking(format); setOutcome(null); setProgress(0);
    try { setOutcome(await saveExport(format, label, await fetchAll(n, setProgress), "pmc")); }
    catch (e) { setOutcome({ error: e instanceof Error ? e.message : "The records could not be fetched." }); }
    setWorking(null);
  };

  return (
    <div role="status" style={{ marginBottom: 12, padding: "10px 12px", background: c.chipBg, border: `1px solid ${c.line}`, borderRadius: 3, fontSize: 12, color: c.ink2 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
        <div style={{ fontWeight: 600, color: c.ink, lineHeight: 1.5 }}>{report.summary}</div>
        {onBack && <button type="button" onClick={onBack} style={{ ...tbBtn(c), padding: "3px 10px", fontSize: 11.5 }}>← Back to the list</button>}
      </div>
      {report.listNote && <div style={{ ...small, marginTop: 4 }}>{report.listNote}</div>}
      {report.cautions.length > 0 && (
        <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
          {report.cautions.map(x => <li key={x} style={{ ...small, marginTop: 2 }}>{x}</li>)}
        </ul>
      )}
      {report.total > 0 && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
          <span style={{ fontSize: 11, fontFamily: MONO, color: c.ink3, letterSpacing: 0.5, textTransform: "uppercase" }}>
            {working ? `Fetching ${progress.toLocaleString("en-US")} of ${count}…` : report.total > n ? `Export the ${count} most relevant` : `Export all ${count}`}
          </span>
          {EXPORT_FORMATS.map(({ format, label, title }) => (
            <button key={format} type="button" title={title} aria-label={`Export ${report.total > n ? `the ${count} most relevant` : `all ${count}`} records as ${label}`}
              disabled={working != null} onClick={() => exportAll(format, label)} style={exportBtn(c, working != null)}>
              {working === format ? "Exporting…" : label}
            </button>
          ))}
        </div>
      )}
      {report.total > n && <div style={{ ...small, marginTop: 4 }}>An export stops at {count} records. Narrow the search to screen the rest.</div>}
      {outcome && <ExportOutcomeNote c={c} outcome={outcome} />}
      <details style={{ marginTop: 8 }}>
        <summary style={{ cursor: "pointer", color: c.accent, fontSize: 12 }}>For your methods section</summary>
        <p style={{ margin: "6px 0", lineHeight: 1.55, color: c.ink2 }}>{report.methods}</p>
        <button type="button" onClick={() => copy(report.methods)} style={{ ...tbBtn(c), padding: "3px 10px", fontSize: 11.5 }}>
          {copyState === "copied" ? "✓ Copied" : copyState === "failed" ? "Couldn't copy — select the text" : "Copy paragraph"}
        </button>
      </details>
      <details style={{ marginTop: 6 }}>
        <summary style={{ cursor: "pointer", color: c.accent, fontSize: 12 }}>The two searches</summary>
        <div style={{ ...small, marginTop: 6 }}>PubMed</div>
        <div style={{ fontFamily: MONO, fontSize: 11.5, color: c.ink, wordBreak: "break-word", whiteSpace: "pre-wrap" }}>{report.pubmedQuery}</div>
        <div style={{ ...small, marginTop: 6 }}>PubMed Central</div>
        <div style={{ fontFamily: MONO, fontSize: 11.5, color: c.ink, wordBreak: "break-word", whiteSpace: "pre-wrap" }}>{report.pmcQuery}</div>
      </details>
    </div>
  );
}

// Under a PubMed Central query: the way to the comparison, with what it does.
function FullTextButton({ c, busy, onClick }: { c: Theme; busy: boolean; onClick: () => void }) {
  return (
    <div style={{ marginTop: 10 }}>
      <button type="button" onClick={onClick} disabled={busy} style={{ ...tbBtn(c), color: c.accent, borderColor: c.accent, opacity: busy ? 0.5 : 1, cursor: busy ? "default" : "pointer" }}>
        {busy ? "Comparing…" : "What full text adds"}
      </button>
      <p style={{ fontSize: 11.5, color: c.ink3, margin: "6px 0 0", fontFamily: SANS, lineHeight: 1.5 }}>
        Runs this search in PubMed too, with keywords in title and abstract, and lists the PubMed Central records the PubMed search misses.
      </p>
    </div>
  );
}

// ── Query output box — matches the site's near-black code block ───────────────
// MCP Apps render in a sandboxed iframe: raw window.open() is blocked, so
// opening an external link must go through the host via app.openLink(). The
// host may still deny it (user preference/security policy) — surface that
// instead of silently doing nothing.
type CopyState = "idle" | "copied" | "failed";
// Claude Desktop refuses navigator.clipboard.writeText inside a panel even
// with the clipboardWrite permission declared, so copyText copies by selection
// first. When both routes fail the button says so instead of doing nothing.
function useCopy(): [CopyState, (text: string) => Promise<void>] {
  const [state, setState] = useState<CopyState>("idle");
  const copy = async (text: string) => {
    const ok = await copyText(text);
    setState(ok ? "copied" : "failed");
    if (ok) setTimeout(() => setState("idle"), 2000);
  };
  return [state, copy];
}

function QueryBox({ c, query, copyState, onCopy, source }: { c: Theme; query: string; copyState: CopyState; onCopy: () => void; source: Source }) {
  const copied = copyState === "copied";
  const [linkError, setLinkError] = useState(false);
  const run = async () => {
    setLinkError(false);
    const url = `${SOURCE_HOME[source]}${encodeURIComponent(query.replace(/\n/g, " "))}`;
    try {
      const r = await mcpApp.openLink({ url });
      if (r.isError) setLinkError(true);
    } catch { setLinkError(true); }
  };
  return (
    <div style={{ marginTop: 14 }}>
      <div style={{ fontSize: 11, fontFamily: MONO, color: c.ink3, marginBottom: 6, textTransform: "uppercase", letterSpacing: 0.5 }}>Search string</div>
      <div aria-live="polite" aria-label="Generated search string"
        style={{ padding: "14px 16px", background: c.queryBoxBg, borderRadius: 4, fontFamily: MONO, fontSize: 12.5, color: c.queryBoxFg, whiteSpace: "pre-wrap", wordBreak: "break-word", lineHeight: 1.6 }}>
        {query}
      </div>
      <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
        <button onClick={onCopy} style={{ padding: "9px 18px", background: copied ? c.accent : c.ink, color: c.surface, border: "none", borderRadius: 3, fontSize: 12, cursor: "pointer", fontFamily: SANS, fontWeight: 500, letterSpacing: 0.3 }}>
          {copied ? "Copied to clipboard" : "Copy to Clipboard"}
        </button>
        <button onClick={run}
          style={{ padding: "9px 18px", background: "transparent", color: c.accent, border: `1px solid ${c.accent}`, borderRadius: 3, fontSize: 12, cursor: "pointer", fontFamily: SANS, fontWeight: 500, letterSpacing: 0.3 }}>
          Run in {SOURCE_LABEL[source]}
        </button>
        {copyState === "failed" && <div role="alert" style={{ fontSize: 11.5, color: c.error, alignSelf: "center" }}>Copying was blocked here — select the string above and copy it by hand.</div>}
        {linkError && <div role="alert" style={{ fontSize: 11.5, color: c.error, alignSelf: "center" }}>Host blocked opening the link — copy the string above and paste it into {SOURCE_LABEL[source]} directly.</div>}
      </div>
      {source === "pmc" && <p style={{ margin: "10px 0 0", fontSize: 11.5, color: c.ink3, lineHeight: 1.5, fontFamily: SANS }}>{PMC_COVERAGE_NOTE}</p>}
    </div>
  );
}

// ── Pool-chip synonyms panel — the site's "≈" button on MeSH/ERIC pool chips.
// Distinct from the Vocabulary Explorer tab: entry terms/broader/narrower here
// add directly to the pool rather than re-centering a search.
function SynPanel({ c, panel, expanded, setExpanded, pool, onAddKeyword, onAddVocab }: {
  c: Theme; panel: SynPanelState; expanded: { bt?: boolean; nt?: boolean }; setExpanded: React.Dispatch<React.SetStateAction<{ bt?: boolean; nt?: boolean }>>;
  pool: Pool; onAddKeyword: (t: string) => void; onAddVocab: (vocab: "mesh" | "eric", t: string) => void;
}) {
  const isMesh = panel.vocab === "mesh";
  // MeSH only: the ERIC Thesaurus is a bundled snapshot, so naming NLM would be wrong.
  const slow = useSlowNotice(!!panel.loading && isMesh);
  const vocabPool = isMesh ? pool.mesh : pool.eric;
  const vocabColor = isMesh ? c.mesh : c.eric;
  const vocabBg = isMesh ? c.meshSoft : c.ericSoft;

  const kwBtn = (t: string) => {
    const inPool = pool.keywords.includes(t);
    return (
      <button key={t} onClick={() => !inPool && onAddKeyword(t)} aria-disabled={inPool}
        title={inPool ? `${t} is in the keyword pool` : `Add "${t}" to the keyword pool`}
        style={{ padding: "3px 8px", fontSize: 11, fontFamily: MONO, cursor: inPool ? "default" : "pointer", background: inPool ? c.kw : c.kwSoft, color: inPool ? "#fff" : c.kw, border: "none", borderRadius: 2 }}>
        {inPool ? "✓ " : "+ "}{t}
      </button>
    );
  };
  const descBtn = (t: string) => {
    const inPool = vocabPool.includes(t);
    return (
      <button key={t} onClick={() => !inPool && onAddVocab(panel.vocab, t)} aria-disabled={inPool}
        title={inPool ? `${t} is in the ${isMesh ? "MeSH" : "ERIC descriptor"} pool` : `Add "${t}" to the ${isMesh ? "MeSH" : "ERIC descriptor"} pool`}
        style={{ padding: "3px 8px", fontSize: 11, fontFamily: MONO, cursor: inPool ? "default" : "pointer", background: inPool ? vocabColor : vocabBg, color: inPool ? "#fff" : vocabColor, border: "none", borderRadius: 2 }}>
        {inPool ? "✓ " : "+ "}{t}
      </button>
    );
  };
  const hierRow = (label: string, list: string[] | undefined, key: "bt" | "nt") => {
    if (!list?.length) return null;
    const shown = expanded[key] ? list : list.slice(0, 12);
    return (
      <div style={{ marginTop: 6 }}>
        <div style={{ fontSize: 9.5, fontFamily: MONO, color: c.ink3, letterSpacing: 0.4, textTransform: "uppercase", marginBottom: 3 }}>{label}</div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
          {shown.map(descBtn)}
          {list.length > 12 && (
            <button onClick={() => setExpanded(p => ({ ...p, [key]: !p[key] }))}
              style={{ padding: "3px 8px", fontSize: 10.5, fontFamily: SANS, cursor: "pointer", background: "transparent", color: c.ink3, border: `1px dashed ${c.line}`, borderRadius: 2, letterSpacing: 0.3 }}>
              {expanded[key] ? "less ▲" : `+${list.length - 12} more ▼`}
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div style={{ marginTop: 8, padding: "8px 10px", background: c.chipBg, border: `1px solid ${c.line}`, borderRadius: 3 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
        <div style={{ fontSize: 9.5, fontFamily: MONO, color: c.ink3, letterSpacing: 0.4, textTransform: "uppercase" }}>
          synonyms of {panel.term} · {isMesh ? "NLM entry terms" : "ERIC Thesaurus"}
        </div>
      </div>
      {panel.loading ? (
        <div style={{ fontSize: 11.5, color: slow ? c.ink2 : c.ink3, fontStyle: "italic" }}>{slow ? SLOW_LOOKUP_NOTICE : "Looking up synonyms…"}</div>
      ) : panel.error ? (
        <div role="alert" style={{ fontSize: 11.5, color: c.error }}>{panel.error}</div>
      ) : !panel.terms?.length && !panel.bt?.length && !panel.nt?.length ? (
        <div style={{ fontSize: 11.5, color: c.ink3, fontStyle: "italic" }}>
          {isMesh ? "NLM lists no entry terms or hierarchy for this heading." : "The Thesaurus lists no synonyms or broader/narrower terms for this descriptor."}
        </div>
      ) : (
        <>
          {!!panel.terms?.length && <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>{panel.terms.map(kwBtn)}</div>}
          {hierRow("broader descriptors", panel.bt, "bt")}
          {hierRow("narrower descriptors", panel.nt, "nt")}
        </>
      )}
    </div>
  );
}

// ── Vocabulary Explorer ─────────────────────────────────────────────────────────
interface VocabExplorerProps { c: Theme; source: Source; pool: Pool; onAddKeyword: (t: string) => void; onAddVocab: (t: string) => void }
function VocabExplorer({ c, source, pool, onAddKeyword, onAddVocab }: VocabExplorerProps) {
  const vocab: "mesh" | "eric" = source === "eric" ? "eric" : "mesh";
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<VocabRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const [details, setDetails] = useState<VocabDetailsState | null>(null);
  const epochRef = useRef(0);
  // MeSH only, same reason as SynPanel above.
  const slow = useSlowNotice(loading && vocab === "mesh");
  const detailsSlow = useSlowNotice(!!details?.loading && vocab === "mesh");

  const runSearch = async (q: string) => {
    setQuery(q); setDetails(null);
    if (q.trim().length < 2) { setRows([]); setErr(""); return; }
    const my = ++epochRef.current;
    setLoading(true); setErr("");
    try {
      const r = await callTool<{ rows: VocabRow[]; error?: string }>("reviewseed_vocab_search", { vocab, query: q });
      if (epochRef.current !== my) return;
      if (r.error) setErr(r.error);
      setRows(r.rows ?? []);
    } catch { if (epochRef.current === my) { setRows([]); setErr("Search failed."); } }
    if (epochRef.current === my) setLoading(false);
  };

  const toggleDetails = async (row: VocabRow) => {
    if (details?.label === row.label) { setDetails(null); return; }
    setDetails({ label: row.label, vocab, loading: true });
    try {
      const d = await callTool<{ scopeNote: string; terms: string[]; bt: string[]; nt: string[]; error?: string }>(
        "reviewseed_vocab_details", { vocab, label: row.label, id: row.id },
      );
      setDetails({ label: row.label, vocab, loading: false, scopeNote: d.scopeNote, terms: d.terms, bt: d.bt, nt: d.nt, error: d.error });
    } catch { setDetails({ label: row.label, vocab, loading: false, error: LOOKUP_FAILED }); }
  };

  const vocabPool = source === "eric" ? pool.eric : pool.mesh;

  return (
    <div>
      <input value={query} onChange={e => runSearch(e.target.value)}
        placeholder={vocab === "mesh" ? "Search MeSH headings or synonyms (e.g. heart attack)" : "Search the ERIC Thesaurus (descriptors or synonyms)"}
        aria-label={`Search ${vocab === "mesh" ? "MeSH" : "ERIC Thesaurus"}`} style={inputStyle(c)} />
      <div style={{ marginTop: 6, fontSize: 10.5, color: c.ink3, fontFamily: MONO, letterSpacing: 0.3 }}>headings &amp; entry terms · expand a row for scope note, synonyms, hierarchy</div>
      <div role="status" aria-live="polite" style={{ marginTop: 8, maxHeight: 320, overflowY: "auto" }}>
        {loading && <div style={{ fontSize: 12, color: slow ? c.ink2 : c.ink3, padding: "4px 0" }}>{slow ? SLOW_LOOKUP_NOTICE : "Searching…"}</div>}
        {err && <div role="alert" style={{ fontSize: 12, color: c.error }}>{err}</div>}
        {!loading && !err && query.trim().length >= 2 && rows.length === 0 && (
          <div style={{ fontSize: 12, color: c.ink3, fontStyle: "italic" }}>No headings or entry terms match "{query}".</div>
        )}
        {rows.map(row => {
          const inPool = vocabPool.includes(row.label);
          const open = details?.label === row.label;
          return (
            <div key={row.id ?? row.label} style={{ padding: "8px 0", borderBottom: `1px solid ${c.line}` }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <div>
                  <div style={{ fontSize: 12.5, color: c.ink, lineHeight: 1.35 }}>{row.label}</div>
                  {row.via && <div style={{ fontSize: 10.5, color: c.ink3, fontStyle: "italic", marginTop: 1 }}>matched "{row.via}" → use {row.label}</div>}
                </div>
                <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                  <button onClick={() => toggleDetails(row)} aria-expanded={open}
                    style={{ fontSize: 10, padding: "3px 7px", fontFamily: SANS, background: "transparent", color: c.ink3, border: `1px solid ${c.line}`, borderRadius: 3, cursor: "pointer", letterSpacing: 0.3 }}>
                    {open ? "details ▴" : "details ▾"}
                  </button>
                  <button aria-disabled={inPool} onClick={() => !inPool && onAddVocab(row.label)}
                    style={{ fontSize: 10, padding: "3px 9px", fontFamily: SANS, background: "transparent", color: inPool ? c.ink3 : c.mesh, border: `1px solid ${inPool ? c.line : c.mesh}`, borderRadius: 3, cursor: inPool ? "default" : "pointer", fontWeight: 500, letterSpacing: 0.5, textTransform: "uppercase" }}>
                    {inPool ? "Added" : "Add"}
                  </button>
                </div>
              </div>
              {open && (
                <div style={{ marginTop: 6, padding: "8px 10px", background: c.chipBg, borderRadius: 3 }}>
                  {details?.loading ? <div style={{ fontSize: 11.5, color: detailsSlow ? c.ink2 : c.ink3, fontStyle: "italic" }}>{detailsSlow ? SLOW_LOOKUP_NOTICE : "Looking up details…"}</div> : details?.error ? (
                    <div role="alert" style={{ fontSize: 11.5, color: c.error }}>{details.error}</div>
                  ) : (
                    <>
                      {details?.scopeNote && <div style={{ fontSize: 11.5, color: c.ink2, lineHeight: 1.5, marginBottom: 6 }}>{details.scopeNote}</div>}
                      {!!details?.terms?.length && (
                        <div style={{ marginBottom: 6 }}>
                          <div style={{ fontSize: 9.5, fontFamily: MONO, color: c.ink3, letterSpacing: 0.4, textTransform: "uppercase", marginBottom: 3 }}>{vocab === "mesh" ? "entry terms" : "use for (synonyms)"}</div>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>{details.terms.map(t => <Chip key={t} c={c} term={t} type="keyword" onClick={() => onAddKeyword(t)} />)}</div>
                        </div>
                      )}
                      {!!details?.bt?.length && (
                        <div style={{ marginBottom: 6 }}>
                          <div style={{ fontSize: 9.5, fontFamily: MONO, color: c.ink3, letterSpacing: 0.4, textTransform: "uppercase", marginBottom: 3 }}>broader</div>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>{details.bt.map(t => <button key={t} onClick={() => runSearch(t)} style={{ padding: "3px 8px", fontSize: 11, fontFamily: MONO, cursor: "pointer", background: "transparent", color: c.ink2, border: `1px solid ${c.line}`, borderRadius: 2 }}>{t}</button>)}</div>
                        </div>
                      )}
                      {!!details?.nt?.length && (
                        <div>
                          <div style={{ fontSize: 9.5, fontFamily: MONO, color: c.ink3, letterSpacing: 0.4, textTransform: "uppercase", marginBottom: 3 }}>narrower</div>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>{details.nt.map(t => <button key={t} onClick={() => runSearch(t)} style={{ padding: "3px 8px", fontSize: 11, fontFamily: MONO, cursor: "pointer", background: "transparent", color: c.ink2, border: `1px solid ${c.line}`, borderRadius: 2 }}>{t}</button>)}</div>
                        </div>
                      )}
                      {!details?.scopeNote && !details?.terms?.length && !details?.bt?.length && !details?.nt?.length && (
                        <div style={{ fontSize: 11.5, color: c.ink3, fontStyle: "italic" }}>No additional detail for this heading.</div>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Advanced Search ────────────────────────────────────────────────────────────
interface AdvancedSearchProps { c: Theme; source: Source; onRun: (query: string) => void; onAddToPool: (query: string) => void; loading: boolean }
function AdvancedSearch({ c, source, onRun, onAddToPool, loading }: AdvancedSearchProps) {
  const [fields, setFields] = useState<AdvField[]>([]);
  const [rows, setRows] = useState<AdvRow[]>([{ field: "", value: "", op: "AND" }]);

  useEffect(() => {
    setRows([{ field: "", value: "", op: "AND" }]);
    callTool<{ fields: AdvField[] }>("reviewseed_advanced_search", { source, rows: [] })
      .then(r => setFields(r.fields)).catch(() => setFields([]));
  }, [source]);

  const setRow = (i: number, patch: Partial<AdvRow>) => setRows(p => p.map((r, idx) => idx === i ? { ...r, ...patch } : r));
  const addRow = () => setRows(p => [...p, { field: fields[0]?.tag ?? "all", value: "", op: "AND" }]);
  const removeRow = (i: number) => setRows(p => p.filter((_, idx) => idx !== i));

  const validRows = rows.filter(r => r.value.trim() && r.field);
  const assemble = async (run: boolean) => {
    const r = await callTool<{ query: string }>("reviewseed_advanced_search", { source, rows: validRows.map(r => ({ field: r.field, value: r.value, op: r.op })), run: false });
    if (run) onRun(r.query); else onAddToPool(r.query);
  };
  const rowSelectStyle = { flex: "0 0 170px", fontSize: 12, fontFamily: SANS, borderRadius: 4, border: `1px solid ${c.line}`, padding: "6px 4px", background: c.surface, color: c.ink } as const;

  return (
    <div>
      {rows.map((row, i) => (
        <div key={i} style={{ display: "flex", gap: 6, marginBottom: 6, alignItems: "center" }}>
          {i > 0 && (
            <select value={row.op} onChange={e => setRow(i, { op: e.target.value as AdvRow["op"] })} style={{ ...rowSelectStyle, flex: "0 0 66px" }}>
              <option>AND</option><option>OR</option><option>NOT</option>
            </select>
          )}
          <select value={row.field} onChange={e => setRow(i, { field: e.target.value })} style={rowSelectStyle}>
            <option value="">Field…</option>
            {fields.map(f => <option key={f.tag} value={f.tag}>{f.label}</option>)}
          </select>
          <input value={row.value} onChange={e => setRow(i, { value: e.target.value })} placeholder="value"
            style={{ flex: 1, fontSize: 13, padding: "6px 10px", borderRadius: 4, border: `1px solid ${c.line}`, color: c.ink, background: c.surface, fontFamily: SANS }} />
          {rows.length > 1 && <button onClick={() => removeRow(i)} aria-label="Remove row" style={{ background: "none", border: "none", color: c.ink3, cursor: "pointer", fontSize: 16 }}>×</button>}
        </div>
      ))}
      <button onClick={addRow} style={tbBtn(c)}>+ Add row</button>
      <div style={{ marginTop: 10, display: "flex", gap: 8 }}>
        <button disabled={!validRows.length || loading} onClick={() => assemble(true)} style={primaryBtn(c, !validRows.length || loading)}>
          {loading ? "Searching…" : `Search ${SOURCE_LABEL[source]}`}
        </button>
        <button disabled={!validRows.length} onClick={() => assemble(false)}
          style={{ padding: "10px 16px", background: "transparent", color: c.accent, border: `1px solid ${c.accent}`, borderRadius: 4, cursor: validRows.length ? "pointer" : "not-allowed", fontWeight: 500, fontSize: 12.5, fontFamily: SANS, opacity: validRows.length ? 1 : 0.45 }}>
          Add to pool
        </button>
      </div>
    </div>
  );
}

// ── Boolean Builder ────────────────────────────────────────────────────────────
interface BuilderProps {
  c: Theme; source: Source; pool: Pool; kwFields: Record<string, string>; onFieldChange?: (t: string, f: string) => void;
  /** Run "what full text adds" for this builder's search; offered on PubMed Central when the search has a keyword */
  onFullText?: (args: FullTextArgs) => void;
  fullTextBusy?: boolean;
}
function BooleanBuilder({ c, source, pool, kwFields, onFieldChange, onFullText, fullTextBusy }: BuilderProps) {
  const [selKw, setSelKw] = useState(new Set<string>());
  const [selVocab, setSelVocab] = useState(new Set<string>());
  const [selQ, setSelQ] = useState(new Set<string>());
  const [kwOp, setKwOp] = useState<"OR" | "AND">("OR");
  const [vocabOp, setVocabOp] = useState<"OR" | "AND">("OR");
  const [joinOp, setJoinOp] = useState<"AND" | "OR">("OR");
  const [copyState, copyQuery] = useCopy();

  const toggle = (setter: React.Dispatch<React.SetStateAction<Set<string>>>) => (t: string) =>
    setter(p => { const n = new Set(p); n.has(t) ? n.delete(t) : n.add(t); return n; });

  const vocabPool = source === "eric" ? pool.eric : pool.mesh;
  const vocabType: ChipType = source === "eric" ? "eric" : "mesh";
  const queryPool = sourceQueries(pool, source);

  const subPool: Pool = { ...pool, keywords: [...selKw], mesh: source !== "eric" ? [...selVocab] : [], eric: source === "eric" ? [...selVocab] : [], queries: source === "pubmed" ? [...selQ] : [], ericQueries: source === "eric" ? [...selQ] : [], ctQueries: source === "trials" ? [...selQ] : [], pmcQueries: source === "pmc" ? [...selQ] : [] };
  const query = buildBooleanQuery(subPool, kwFields, { kwOp, vocabOp, joinOp }, source);
  const copy = () => copyQuery(query);
  const opSelect = { fontSize: 12, fontFamily: SANS, borderRadius: 4, border: `1px solid ${c.line}`, padding: "3px 6px", color: c.ink, background: c.surface } as const;

  return (
    <div>
      <p style={{ fontSize: 13, color: c.ink2, marginTop: 0, fontFamily: SANS }}>Click terms to include them in the search string.</p>
      {pool.keywords.length > 0 && (
        <div style={{ marginBottom: 12 }}>
          <div style={{ fontSize: 9.5, fontFamily: MONO, color: c.ink3, letterSpacing: 0.4, textTransform: "uppercase", marginBottom: 4 }}>Keywords</div>
          <div style={{ display: "flex", flexWrap: "wrap" }}>{pool.keywords.map(t => <Chip key={t} c={c} term={t} type="keyword" selected={selKw.has(t)} onClick={() => toggle(setSelKw)(t)} field={kwFields[t]} onFieldChange={onFieldChange} fullText={source === "pmc"} />)}</div>
        </div>
      )}
      {vocabPool.length > 0 && (
        <div style={{ marginBottom: 12 }}>
          <div style={{ fontSize: 9.5, fontFamily: MONO, color: c.ink3, letterSpacing: 0.4, textTransform: "uppercase", marginBottom: 4 }}>{source === "eric" ? "ERIC Descriptors" : "MeSH Headings"}</div>
          <div style={{ display: "flex", flexWrap: "wrap" }}>{vocabPool.map(t => <Chip key={t} c={c} term={t} type={vocabType} selected={selVocab.has(t)} onClick={() => toggle(setSelVocab)(t)} />)}</div>
        </div>
      )}
      {queryPool.length > 0 && (
        <div style={{ marginBottom: 12 }}>
          <div style={{ fontSize: 9.5, fontFamily: MONO, color: c.ink3, letterSpacing: 0.4, textTransform: "uppercase", marginBottom: 4 }}>Advanced-search snippets</div>
          <div style={{ display: "flex", flexWrap: "wrap" }}>{queryPool.map(t => <Chip key={t} c={c} term={t} type="query" selected={selQ.has(t)} onClick={() => toggle(setSelQ)(t)} />)}</div>
        </div>
      )}
      {(selKw.size > 0 || selVocab.size > 0) && (
        <div style={{ display: "flex", gap: 16, marginBottom: 12, flexWrap: "wrap" }}>
          <label style={{ fontSize: 11, fontFamily: SANS, color: c.ink2 }}>Keyword op <select value={kwOp} onChange={e => setKwOp(e.target.value as any)} style={opSelect}><option>OR</option><option>AND</option></select></label>
          <label style={{ fontSize: 11, fontFamily: SANS, color: c.ink2 }}>Vocab op <select value={vocabOp} onChange={e => setVocabOp(e.target.value as any)} style={opSelect}><option>OR</option><option>AND</option></select></label>
          <label style={{ fontSize: 11, fontFamily: SANS, color: c.ink2 }}>Join <select value={joinOp} onChange={e => setJoinOp(e.target.value as any)} style={opSelect}><option>AND</option><option>OR</option></select></label>
        </div>
      )}
      {source === "pmc" && pool.keywords.length > 0 && (
        <p style={{ fontSize: 11.5, color: c.ink3, margin: "0 0 12px", fontFamily: SANS, lineHeight: 1.5 }}>
          Each keyword is searched in the title and abstract unless you choose <strong>full text</strong> on its chip. Full text finds terms that never reach an abstract, and many more records with them.
        </p>
      )}
      {query && <QueryBox c={c} query={query} copyState={copyState} onCopy={copy} source={source} />}
      {query && source === "pmc" && selKw.size > 0 && onFullText && (
        <FullTextButton c={c} busy={!!fullTextBusy} onClick={() => onFullText({ pool: subPool, kwFields, booleanOpts: { kwOp, vocabOp, joinOp } })} />
      )}
    </div>
  );
}

// ── Framework Builder ──────────────────────────────────────────────────────────
function FrameworkBuilder({ c, source, pool, kwFields, onFullText, fullTextBusy }: BuilderProps) {
  const [fwKey, setFwKey] = useState("PICO");
  const [buckets, setBuckets] = useState<BucketMap>({});
  const [customBuckets, setCustomBuckets] = useState<CustomBucket[]>([{ key: "c1", label: "Concept 1" }, { key: "c2", label: "Concept 2" }, { key: "c3", label: "Concept 3" }]);
  const [dragTerm, setDragTerm] = useState<string | null>(null);
  const [copyState, copyQuery] = useCopy();

  const fw = fwKey === "Custom" ? { ...FRAMEWORKS.Custom, buckets: customBuckets } : FRAMEWORKS[fwKey];
  const vocabPool = source === "eric" ? pool.eric : pool.mesh;
  const vocabType: ChipType = source === "eric" ? "eric" : "mesh";
  const queryPool = sourceQueries(pool, source);
  const allTerms = [...pool.keywords, ...vocabPool, ...queryPool];
  const placed = new Set(Object.values(buckets).flat());
  const unplaced = allTerms.filter(t => !placed.has(t));

  const dropInto = (key: string) => (e: React.DragEvent) => {
    e.preventDefault();
    if (!dragTerm) return;
    setBuckets(p => ({ ...p, [key]: [...(p[key] ?? []).filter(t => t !== dragTerm), dragTerm] }));
    setDragTerm(null);
  };
  const removeFrom = (key: string, term: string) => setBuckets(p => ({ ...p, [key]: (p[key] ?? []).filter(t => t !== term) }));
  // Pick-then-place: the route into a bucket that needs no mouse drag. Pick one
  // or more terms (click, tap, Enter or Space), then press "Add here" on a bucket.
  const [picked, setPicked] = useState(new Set<string>());
  const togglePick = (t: string) => setPicked(p => { const n = new Set(p); n.has(t) ? n.delete(t) : n.add(t); return n; });
  const livePicked = unplaced.filter(t => picked.has(t));
  const placeInto = (key: string) => {
    if (!livePicked.length) return;
    setBuckets(p => ({ ...p, [key]: [...(p[key] ?? []).filter(t => !livePicked.includes(t)), ...livePicked] }));
    setPicked(new Set());
  };

  const query = buildFrameworkQuery(fwKey === "Custom" ? "Custom" : fwKey, buckets, pool, kwFields, source);
  const copy = () => copyQuery(query.replace(/\n/g, " "));
  const termType = (t: string): ChipType => pool.keywords.includes(t) ? "keyword" : vocabPool.includes(t) ? vocabType : "query";

  const addCustomBucket = () => customBuckets.length < 6 && setCustomBuckets(p => [...p, { key: `c${p.length + 1}`, label: `Concept ${p.length + 1}` }]);
  const removeCustomBucket = (key: string) => setCustomBuckets(p => p.length > 1 ? p.filter(b => b.key !== key) : p);
  const renameCustomBucket = (key: string, label: string) => setCustomBuckets(p => p.map(b => b.key === key ? { ...b, label } : b));

  return (
    <div>
      <div style={{ display: "flex", gap: 10, alignItems: "center", marginBottom: 8, flexWrap: "wrap" }}>
        <select value={fwKey} onChange={e => { setFwKey(e.target.value); setBuckets({}); }}
          style={{ fontSize: 13, fontFamily: SERIF, fontWeight: 500, padding: "6px 10px", borderRadius: 4, border: `1px solid ${c.line}`, color: c.ink, background: c.surface }}>
          {Object.entries(FRAMEWORKS).map(([k, f]) => <option key={k} value={k}>{f.label} — {f.tag}</option>)}
        </select>
        <span style={{ fontSize: 11.5, color: c.ink3, fontFamily: SANS }}>{fw.full}</span>
      </div>
      <p style={{ fontSize: 12, color: c.ink3, marginTop: 0, fontFamily: SANS }}>{fw.blurb} Pick terms, then choose a bucket (or drag them in); terms within a bucket are OR'd, buckets are AND'd.</p>

      <div style={{ marginBottom: 14 }}>
        <div style={{ fontSize: 9.5, fontFamily: MONO, color: c.ink3, letterSpacing: 0.4, textTransform: "uppercase", marginBottom: 6 }}>Term pool — pick, then choose a bucket</div>
        <div style={{ minHeight: 36, padding: 6, background: c.chipBg, borderRadius: 4, border: `1px dashed ${c.line}` }}>
          {unplaced.length === 0 && <span style={{ fontSize: 12, color: c.ink3, padding: "4px 8px" }}>All terms placed, or no terms harvested yet.</span>}
          <div style={{ display: "flex", flexWrap: "wrap" }}>{unplaced.map(t => <Chip key={t} c={c} term={t} type={termType(t)} selected={picked.has(t)} onClick={() => togglePick(t)} draggable onDragStart={e => { e.dataTransfer.effectAllowed = "move"; setDragTerm(t); }} />)}</div>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 14 }}>
        {fw.buckets.map(b => (
          <div key={b.key} onDragOver={e => e.preventDefault()} onDrop={dropInto(b.key)}
            style={{ border: `1px dashed ${c.line}`, borderRadius: 4, padding: 10, minHeight: 64, background: c.bg }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
              {fwKey === "Custom" ? (
                <input value={b.label} onChange={e => renameCustomBucket(b.key, e.target.value)}
                  style={{ fontSize: 11, fontFamily: SANS, fontWeight: 700, color: c.accent, border: "none", background: "transparent", width: "70%", textTransform: "uppercase", letterSpacing: 0.5 }} />
              ) : <div style={{ fontSize: 11, fontFamily: SANS, fontWeight: 700, color: c.accent, textTransform: "uppercase", letterSpacing: 0.5 }}>{b.label}</div>}
              {fwKey === "Custom" && customBuckets.length > 1 && <button onClick={() => removeCustomBucket(b.key)} style={{ background: "none", border: "none", color: c.ink3, cursor: "pointer" }}>×</button>}
            </div>
            <div style={{ display: "flex", flexWrap: "wrap" }}>{(buckets[b.key] ?? []).map(t => <Chip key={t} c={c} term={t} type={termType(t)} selected onRemove={() => removeFrom(b.key, t)} />)}</div>
            {livePicked.length > 0 && (
              <button type="button" onClick={() => placeInto(b.key)}
                aria-label={`Add ${livePicked.length === 1 ? livePicked[0] : `${livePicked.length} picked terms`} to ${b.label || "bucket"}`}
                style={{ display: "block", width: "100%", marginTop: 4, padding: "5px 8px", background: c.accent, color: "#fff", border: "none", borderRadius: 3, fontSize: 11, fontFamily: SANS, fontWeight: 600, cursor: "pointer" }}>
                + Add {livePicked.length} here
              </button>
            )}
            {!(buckets[b.key] ?? []).length && !livePicked.length && <span style={{ fontSize: 11.5, color: c.ink3, fontStyle: "italic" }}>No terms yet</span>}
          </div>
        ))}
      </div>
      {fwKey === "Custom" && customBuckets.length < 6 && <button onClick={addCustomBucket} style={{ ...tbBtn(c), marginBottom: 10 }}>+ Add concept</button>}

      {query && <QueryBox c={c} query={query} copyState={copyState} onCopy={copy} source={source} />}
      {query && source === "pmc" && pool.keywords.some(k => placed.has(k)) && onFullText && (
        <FullTextButton c={c} busy={!!fullTextBusy} onClick={() => onFullText({ pool, kwFields, framework: { key: fwKey, buckets } })} />
      )}
    </div>
  );
}

// ── Main App ───────────────────────────────────────────────────────────────────
function ReviewSeed() {
  const [dark, setDark] = useState(false);
  const c: Theme = dark ? T.dark : T.light;

  const [source, setSource] = useState<Source>("pubmed");
  const [mode, setMode] = useState<Mode>("search");
  const [tab, setTab] = useState<Tab>("harvest");
  const [query, setQuery] = useState("");
  const [pasteText, setPasteText] = useState("");
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  // Pasted entries that produced no record. Shown under the paste box so a
  // list that comes back short says which references are missing.
  const [unmatched, setUnmatched] = useState<UnmatchedReport | null>(null);
  // Why the list has no citation counts (server/citations.ts), when it has none
  const [citationsNote, setCitationsNote] = useState("");
  const [articles, setArticles] = useState<Article[]>([]);
  const [selected, setSelected] = useState(new Set<string>());
  // Set while the list shows a snowballing's candidates and not a search or
  // lookup. `back` is the list it was run from, so the seeds are one click away.
  // A snowballing from a PubMed Central list shows PubMed records, so `back`
  // also keeps the source it was run from
  const [snowball, setSnowball] = useState<{ report: SnowballReport; back: { articles: Article[]; total: number; selected: Set<string>; page: number; source?: Source; fullText?: FullTextState } | null } | null>(null);
  // The search the list came from, so a PubMed Central record can show where
  // that search's full-text keywords matched; and what each record showed
  const [listQuery, setListQuery] = useState("");
  const [passages, setPassages] = useState<Record<string, PassageView | "loading">>({});
  // Set while the list shows what full text adds. `args` repeat the call for
  // later pages and the export; `back` is the list it replaced.
  const [fullText, setFullText] = useState<FullTextState>(null);
  // A comparison that lists nothing replaces no list: its one line is shown instead
  const [fullTextNote, setFullTextNote] = useState("");
  const [pool, setPool] = useState<Pool>({ keywords: [], mesh: [], eric: [], queries: [], ericQueries: [], ctQueries: [], pmcQueries: [] });
  // Reporting foundations, no UI of their own yet: where each pooled term came
  // from, and every search actually executed (date + count per database, which
  // PRISMA-S requires and nothing can reconstruct after the fact).
  const [termSources, setTermSources] = useState<TermSources>({});
  const [searchLog, setSearchLog] = useState<SearchLogEntry[]>([]);
  const [kwFields, setKwFields] = useState<Record<string, string>>({});
  const [guideOpen, setGuideOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [synPanel, setSynPanel] = useState<SynPanelState | null>(null);
  const [synExpanded, setSynExpanded] = useState<{ bt?: boolean; nt?: boolean }>({});

  // Folding. null until the host has said which tool call made this panel:
  // a search, lookup or advanced search starts folded to one strip, the
  // workspace opener starts open, and a choice made earlier for this same call
  // is restored. With no host at all (the page opened on its own) it is open.
  const [open, setOpen] = useState<boolean | null>(() => (window.parent === window ? true : null));
  const foldKeyRef = useRef<string | null>(null);
  const stripRef = useRef<HTMLButtonElement>(null);
  const applyOpen = (next: boolean) => { setOpen(next); rememberFold(foldKeyRef.current, next); };
  /** Folding from the foot of the panel puts the reader back at the strip */
  const hideFromFoot = () => { applyOpen(false); stripRef.current?.focus(); window.scrollTo({ top: 0 }); };
  const settleFold = () => {
    const info = mcpApp.getHostContext()?.toolInfo;
    const toolName = info?.tool?.name;
    foldKeyRef.current = toolName ? foldKey(toolName, info?.id) : null;
    setOpen(cur => cur ?? recallFold(foldKeyRef.current) ?? startsOpen(toolName, document.documentElement.dataset.viewsStart));
  };

  // Session-aware open: reviewseed_search/lookup/advanced_search share
  // reviewseed_open's ui:// resource (the SDK's documented multi-tool-one-
  // resource pattern), so calling any of them directly — without ever going
  // through this UI's own callServerTool — opens or refreshes this same
  // panel. app.ontoolinput carries that call's arguments; app.ontoolresult
  // carries its already-computed result (reusing it avoids a duplicate
  // network round-trip); app.getHostContext().toolInfo.tool.name says which
  // of the four tools triggered this instance (ontoolinput/ontoolresult
  // themselves don't include the tool name).
  const skipNextResetRef = useRef(false);
  useEffect(() => {
    let toolArgs: any = null;
    let toolResult: any = null;
    let applied = false;

    const tryApply = () => {
      if (applied) return;
      const toolName = mcpApp.getHostContext()?.toolInfo?.tool?.name;
      if (!toolName) return;

      if (toolName === "reviewseed_open") {
        if (!toolArgs) return; // still wait for ontoolinput, even if it turns out empty
        applied = true;
        const src: Source = toolArgs.source ?? "pubmed";
        skipNextResetRef.current = true;
        setSource(src);
        if (toolArgs.query) { setMode("search"); setQuery(toolArgs.query); runSearchWith(src, toolArgs.query); }
        return;
      }

      if (!toolArgs || !toolResult) return; // need both before there's anything to hydrate
      applied = true;
      const parsed = (() => { try { return JSON.parse(toolResult.content?.[0]?.text ?? "{}"); } catch { return {}; } })();
      const src: Source = toolArgs.source ?? "pubmed";
      skipNextResetRef.current = true;

      if (toolName === "reviewseed_search") {
        setSource(src); setMode("search"); setQuery(toolArgs.query ?? ""); setPage(toolArgs.page ?? 1);
        applyResult(parsed);
        setListQuery(toolArgs.query ?? "");
      } else if (toolName === "reviewseed_lookup") {
        setSource(src); setMode("paste"); setPasteText(toolArgs.text ?? "");
        applyResult(parsed);
        setUnmatched(unmatchedOf(parsed));
        if (parsed.articles?.length) setSelected(tickFound(parsed.articles));
      } else if (toolName === "reviewseed_advanced_search") {
        setSource(src); setMode("search");
        if (parsed.query) setQuery(parsed.query);
        if (parsed.articles) applyResult(parsed);
        setListQuery(parsed.query ?? "");
      } else if (toolName === "reviewseed_snowball") {
        // Snowballing returns PubMed records whatever the seeds, and the call carries no source
        setSource("pubmed"); setMode("search");
        applyResult(parsed);
        if (parsed.snowball) setSnowball({ report: parsed.snowball, back: null });
      } else if (toolName === "reviewseed_full_text_adds") {
        // Its list is PubMed Central's, and the call carries no source
        setSource("pmc"); setMode("search");
        if (parsed.error) { setError(parsed.error); return; }
        const { page: _page, pageSize: _size, detail: _detail, ...args } = toolArgs ?? {};
        if (parsed.articles?.length) {
          applyResult(parsed);
          setFullText({ report: parsed, args, back: null });
          setPage(toolArgs?.page ?? 1);
        } else {
          setFullTextNote(parsed.summary ?? "");
        }
      }
    };

    mcpApp.ontoolinput = params => { toolArgs = params.arguments; tryApply(); };
    mcpApp.ontoolresult = params => { toolResult = params; tryApply(); };
    mcpApp.connect().then(() => { settleFold(); tryApply(); }).catch(() => { settleFold(); /* no host bridge available; tryApply's toolName guard already no-ops safely */ });
    // A host that never answers must not leave the panel stuck on "Loading…"
    const giveUp = setTimeout(() => setOpen(cur => cur ?? true), 3000);
    return () => clearTimeout(giveUp);
  }, []);
  useEffect(() => {
    if (skipNextResetRef.current) { skipNextResetRef.current = false; return; }
    setQuery(""); setPasteText(""); setArticles([]); setSelected(new Set()); setError(""); setPage(1); setUnmatched(null); setSnowball(null); setFullText(null); setFullTextNote(""); setListQuery("");
  }, [source, mode]);
  // Passages belong to the records they were read for
  useEffect(() => { setPassages({}); }, [articles]);

  const setField = (term: string, field: string) => setKwFields(p => ({ ...p, [term]: field }));
  const poolKey = (t: "keyword" | "vocab" | "query"): keyof Pool =>
    t === "keyword" ? "keywords" : t === "vocab" ? (source === "eric" ? "eric" : "mesh") : (source === "eric" ? "ericQueries" : source === "trials" ? "ctQueries" : source === "pmc" ? "pmcQueries" : "queries");
  // Term provenance — a SIDECAR to the pool, deliberately not part of it, so
  // the query builders keep taking plain string arrays and the cross-repo
  // query-parity fixtures stay untouched. `from` is how the term ENTERED the
  // pool (first origin wins); `ids` are the records carrying it and accumulate
  // as more seeds corroborate the term. Read by buildSearchProtocol — see
  // docs/REPORTS-ROADMAP.md §2.1 in the website repo.
  const recordProv = (key: keyof Pool, term: string, prov?: { from?: TermOrigin; ids?: string[] }) => {
    if (!prov) return;
    setTermSources(p => {
      const cur = p[key]?.[term];
      const ids = [...(cur?.ids ?? [])];
      for (const id of prov.ids ?? []) if (id && !ids.includes(id)) ids.push(id);
      return { ...p, [key]: { ...(p[key] ?? {}), [term]: { ids, from: cur?.from ?? prov.from ?? "manual" } } };
    });
  };
  const addToPool = (t: "keyword" | "vocab" | "query", term: string, prov?: { from?: TermOrigin; ids?: string[] }) => {
    const key = poolKey(t);
    setPool(p => (p[key] ?? []).includes(term) ? p : { ...p, [key]: [...(p[key] ?? []), term] });
    // Recorded even when already pooled — a second record carrying the same
    // term is still evidence worth keeping.
    recordProv(key, term, prov);
  };
  // Vocab-explicit variants for the synonyms panel — a MeSH/ERIC broader/
  // narrower term always belongs to that vocab's pool regardless of which
  // source is currently toggled (the Harvest tab shows all pools at once).
  const addKeyword = (term: string) => {
    setPool(p => p.keywords.includes(term) ? p : { ...p, keywords: [...p.keywords, term] });
    recordProv("keywords", term, { from: "synonym" });
  };
  const addVocabTerm = (vocab: "mesh" | "eric", term: string) => {
    setPool(p => p[vocab].includes(term) ? p : { ...p, [vocab]: [...p[vocab], term] });
    recordProv(vocab, term, { from: "synonym" });
  };

  // "≈" synonyms panel on pool chips — entry terms + broader/narrower for a
  // harvested MeSH/ERIC term, sourced from the same tool the Vocabulary
  // Explorer tab uses, but surfaced right on the pool chip that grew it.
  const showSynonyms = async (term: string, vocab: "mesh" | "eric") => {
    if (synPanel?.term === term && synPanel?.vocab === vocab) { setSynPanel(null); return; }
    setSynPanel({ term, vocab, loading: true });
    setSynExpanded({});
    try {
      const d = await callTool<{ terms: string[]; bt: string[]; nt: string[]; error?: string }>("reviewseed_vocab_details", { vocab, label: term });
      setSynPanel(p => (p?.term === term && p?.vocab === vocab) ? { term, vocab, loading: false, terms: d.terms, bt: d.bt, nt: d.nt, error: d.error } : p);
    } catch {
      setSynPanel(p => (p?.term === term && p?.vocab === vocab) ? { term, vocab, loading: false, terms: [], bt: [], nt: [], error: LOOKUP_FAILED } : p);
    }
  };

  // `log` records the search in the protocol's audit trail. Passed only where
  // the UI knows the exact string that was executed — reviewseed_search and the
  // advanced builder. Author search and citation lookup assemble their query
  // inside the server tool, so logging what the UI sent would misreport what
  // actually ran; they're omitted deliberately rather than approximated.
  const applyResult = (r: { articles: Article[]; total?: number; error?: string; citationsNote?: string }, log?: { source: Source; query: string }) => {
    // Any new list replaces a snowballing's candidates or a full-text list; each sets its own afterwards
    setSnowball(null); setFullText(null); setFullTextNote("");
    setCitationsNote(r.citationsNote ?? "");
    if (r.error) { setError(r.error); setArticles([]); return; }
    setArticles(r.articles); setTotal(r.total ?? r.articles.length);
    if (log) setSearchLog(l => [...l, { at: new Date().toISOString(), source: log.source, query: log.query, total: r.total ?? r.articles.length }]);
    if (!r.articles.length) setError(NO_RESULTS);
  };

  // Explicit-args variant so the initial-hydration effect (which fires before
  // setSource/setQuery have flushed into the `source`/`query` closures below)
  // can run a search without racing React's batched state updates.
  const runSearchWith = async (src: Source, q: string, targetPage = 1) => {
    setLoading(true); setError(""); setSelected(new Set());
    try { applyResult(await callTool("reviewseed_search", { source: src, query: q, page: targetPage, pageSize: 10 }), targetPage === 1 ? { source: src, query: q } : undefined); setPage(targetPage); setListQuery(q); }
    catch { setError("Search failed. Check your connection and try again."); }
    setLoading(false);
  };
  const doSearch = (targetPage = 1) => { if (query.trim()) return runSearchWith(source, query, targetPage); };

  const doLookup = async () => {
    if (!pasteText.trim()) return;
    setLoading(true); setError(""); setSelected(new Set()); setUnmatched(null);
    try {
      const r = await callTool<LookupResult>("reviewseed_lookup", { source, text: pasteText });
      applyResult(r);
      setListQuery("");
      setUnmatched(unmatchedOf(r));
      if (r.articles?.length) setSelected(tickFound(r.articles));
    } catch { setError("Lookup failed. Check your connection and try again."); }
    setLoading(false);
  };

  const doAuthorSearch = async (name: string) => {
    setLoading(true); setError(""); setMode("search"); setQuery(`author: ${name}`); setSelected(new Set());
    try { applyResult(await callTool("reviewseed_author_search", { source, name, page: 1 })); setListQuery(""); }
    catch { setError("Author search failed."); }
    setLoading(false);
  };

  // Snowballing from the ticked records. A failure, or a run that finds
  // nothing, leaves the list as it was: the seeds took effort to choose.
  const SNOWBALL_SEEDS = 50;
  // A PubMed Central record is a seed by its PMCID; the candidates are PubMed
  // records whichever list the seeds came from, so the list then shows PubMed
  const doSnowball = async () => {
    const seeds = articles.filter(a => selected.has(a.pmid)).map(a => a.pmid).slice(0, SNOWBALL_SEEDS);
    if (!seeds.length || (source !== "pubmed" && source !== "pmc")) return;
    setLoading(true); setError("");
    try {
      const r = await callTool<SnowballResult>("reviewseed_snowball", { pmids: seeds, limit: 25 });
      if ("error" in r) setError(r.error);
      else if (!r.articles.length) setError(r.snowball.summary);
      else {
        // A What full text adds list is kept too, so Back returns to it whole
        const back = snowball?.back ?? { articles, total, selected, page, source, fullText };
        applyResult(r);
        setSnowball({ report: r.snowball, back });
        setSelected(new Set());
        if (source !== "pubmed") { skipNextResetRef.current = true; setSource("pubmed"); }
      }
    } catch { setError("Snowballing failed. Check your connection and try again."); }
    setLoading(false);
  };
  const backToSeeds = () => {
    const back = snowball?.back;
    if (!back) return;
    if (back.source && back.source !== source) { skipNextResetRef.current = true; setSource(back.source); }
    setArticles(back.articles); setTotal(back.total); setSelected(back.selected); setPage(back.page); setError(""); setSnowball(null);
    if (back.fullText) setFullText(back.fullText);
  };

  // Where it matched: one article read on request, never a whole list
  const passageQuery = fullText ? fullText.report.pmcQuery : listQuery;
  const passageTerms = source === "pmc" && !snowball ? fullTextTermsIn(passageQuery) : [];
  const togglePassages = async (pmcid: string) => {
    if (passages[pmcid]) { setPassages(p => { const n = { ...p }; delete n[pmcid]; return n; }); return; }
    setPassages(p => ({ ...p, [pmcid]: "loading" }));
    let view: PassageView;
    try { view = await callTool<PassageView>("reviewseed_pmc_passages", { pmcid, terms: passageTerms }); }
    catch { view = { error: "The article could not be read. Check your connection and try again." }; }
    setPassages(p => (p[pmcid] ? { ...p, [pmcid]: view } : p));
  };

  // What full text adds, from a builder's search. A comparison that lists
  // nothing leaves the list as it was and says what it found.
  const [fullTextBusy, setFullTextBusy] = useState(false);
  const FULL_TEXT_PAGE = 10;
  const doFullText = async (args: FullTextArgs) => {
    if (fullTextBusy) return;
    setFullTextBusy(true); setLoading(true); setError(""); setFullTextNote("");
    try {
      const r = await callTool<FullTextReport>("reviewseed_full_text_adds", { ...args, page: 1, pageSize: FULL_TEXT_PAGE });
      if (r.error) setError(r.error);
      else if (!r.articles.length) setFullTextNote(r.summary);
      else {
        const back = fullText?.back ?? snowball?.back ?? (articles.length ? { articles, total, selected, page } : null);
        applyResult(r);
        setFullText({ report: r, args, back });
        setSelected(new Set()); setPage(1);
      }
    } catch { setError("The comparison failed. Check your connection and try again."); }
    setLoading(false); setFullTextBusy(false);
  };
  const fullTextPageTo = async (target: number) => {
    if (!fullText || loading) return;
    setLoading(true); setError("");
    try {
      const r = await callTool<FullTextReport>("reviewseed_full_text_adds", { ...fullText.args, page: target, pageSize: FULL_TEXT_PAGE });
      if (r.error) setError(r.error);
      else { setArticles(r.articles); setSelected(new Set()); setPage(target); }
    } catch { setError("That page could not be fetched. Check your connection and try again."); }
    setLoading(false);
  };
  const fetchAllFullText = async (max: number, progress: (n: number) => void): Promise<Article[]> => {
    if (!fullText) return [];
    const out: Article[] = [];
    for (let p = 1; out.length < max; p++) {
      const r = await callTool<FullTextReport>("reviewseed_full_text_adds", { ...fullText.args, page: p, pageSize: FULL_TEXT_EXPORT_PAGE, detail: "full" });
      if (r.error) throw new Error(r.error);
      out.push(...r.articles);
      progress(Math.min(out.length, max));
      if (r.articles.length < FULL_TEXT_EXPORT_PAGE) break;
    }
    return out.slice(0, max);
  };
  const backFromFullText = () => {
    const back = fullText?.back;
    if (!back) return;
    setArticles(back.articles); setTotal(back.total); setSelected(back.selected); setPage(back.page); setError(""); setFullText(null);
  };

  const harvestSelected = () => {
    const sel = articles.filter(a => selected.has(a.pmid));
    setPool(p => ({
      ...p,
      keywords: [...new Set([...p.keywords, ...sel.flatMap(a => a.keywords)])],
      mesh: [...new Set([...p.mesh, ...sel.flatMap(a => a.mesh)])],
      eric: [...new Set([...p.eric, ...sel.flatMap(a => a.eric)])],
    }));
    // One pass for the whole harvest: every term gets the ids of every selected
    // record that carried it, which is what term-yield reporting is computed from.
    setTermSources(p => {
      const next: TermSources = { ...p, keywords: { ...(p.keywords ?? {}) }, mesh: { ...(p.mesh ?? {}) }, eric: { ...(p.eric ?? {}) } };
      const add = (key: "keywords" | "mesh" | "eric", term: string, id: string) => {
        const cur = next[key]![term];
        const ids = [...(cur?.ids ?? [])];
        if (!ids.includes(id)) ids.push(id);
        next[key]![term] = { ids, from: cur?.from ?? "seed" };
      };
      for (const a of sel) {
        a.keywords.forEach(t => add("keywords", t, a.pmid));
        a.mesh.forEach(t => add("mesh", t, a.pmid));
        a.eric.forEach(t => add("eric", t, a.pmid));
      }
      return next;
    });
    setTab("harvest");
  };

  const totalHarvested = pool.keywords.length + pool.mesh.length + pool.eric.length + pool.queries.length + pool.ericQueries.length + pool.ctQueries.length + (pool.pmcQueries?.length ?? 0);

  const summary = summarize({
    sourceLabel: SOURCE_LABEL[source], vocabLabel: source === "eric" ? "Thesaurus" : "MeSH", mode, query,
    shown: articles.length, total, page, loading, error,
    pulled: articles.filter(isPulled).length,
    unmatched: unmatched ? unmatched.unmatched.length + (unmatched.unmatchedMore ?? 0) - (unmatched.unchecked ?? 0) : 0,
    unchecked: unmatched?.unchecked ?? 0,
    poolSize: totalHarvested,
    snowballSeeds: snowball ? snowball.report.seeds.filter(s => s.found).length : 0,
    fullText: !!fullText,
  });

  return (
    // A folded panel is one strip, so it must not claim the frame's full height
    <div style={{ minHeight: open ? "100vh" : undefined, background: c.bg, color: c.ink, fontFamily: SANS }}>
      <div style={{ padding: open ? "10px 18px 0" : "6px 8px" }}>
        {open === null
          ? <FoldStripStatic c={c} title="Loading…" />
          : <FoldStrip c={c} summary={summary} open={open} onToggle={() => applyOpen(!open)} buttonRef={stripRef} />}
      </div>
      {/* Hidden, not removed: the pool, ticked records and the page reached survive folding */}
      <div id={BODY_ID} hidden={!open}>
      {guideOpen && (
        <div role="dialog" aria-modal="true" aria-labelledby="guide-title" style={{ position: "fixed", inset: 0, zIndex: 1000, display: "flex", alignItems: "flex-start", justifyContent: "center", background: dark ? "rgba(0,0,0,0.65)" : "rgba(20,17,13,0.45)", padding: "40px 16px 24px", overflowY: "auto" }}>
          <div style={{ background: c.surface, borderRadius: 6, width: "100%", maxWidth: 680, border: `1px solid ${c.line}`, boxShadow: "0 24px 80px rgba(0,0,0,0.25)" }}>
            <div style={{ padding: "18px 24px", display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: `1px solid ${c.line}` }}>
              <h2 id="guide-title" style={{ margin: 0, color: c.ink, fontSize: 22, fontFamily: SERIF, fontWeight: 500, letterSpacing: -0.3 }}>User Guide</h2>
              <button onClick={() => setGuideOpen(false)} aria-label="Close" style={{ background: "transparent", border: `1px solid ${c.line}`, color: c.ink2, borderRadius: 4, width: 32, height: 32, cursor: "pointer" }}>×</button>
            </div>
            <div style={{ padding: "24px 28px 32px", maxHeight: "70vh", overflowY: "auto" }}>
              {GUIDE.map((s, i) => (
                <section key={i} style={{ marginBottom: 24 }}>
                  <h3 style={{ margin: "0 0 8px", color: c.ink, fontSize: 14, fontFamily: SERIF, fontWeight: 500, borderBottom: `1px solid ${c.line}`, paddingBottom: 6 }}>{s.heading}</h3>
                  <p style={{ margin: 0, fontSize: 13, color: c.ink2, lineHeight: 1.7, whiteSpace: "pre-line", fontFamily: SANS }}>{s.body}</p>
                </section>
              ))}
            </div>
          </div>
        </div>
      )}

      <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 18px", borderBottom: `1px solid ${c.line}`, position: "sticky", top: 0, background: c.bg, zIndex: 10, gap: 8 }}>
        <div onClick={() => setAboutOpen(o => !o)} title="About ReviewSeed" style={{ display: "flex", alignItems: "center", gap: 0, cursor: "pointer", userSelect: "none" }}>
          <SeedMark size={20} color={c.accent} />
          <div style={{ fontFamily: SERIF, fontSize: 20, fontWeight: 500, letterSpacing: -0.5, color: c.ink }}>
            Review<span style={{ color: c.accent, fontStyle: "italic", fontWeight: 400 }}>Seed</span>
          </div>
          {/* BETA pill — remove this span when ReviewSeed exits beta. */}
          <span style={{ display: "inline-flex", alignItems: "center", height: 16, padding: "0 6px", marginLeft: 8, background: c.accent, color: c.bg, fontFamily: SANS, fontSize: 8.5, fontWeight: 600, letterSpacing: 1.3, textTransform: "uppercase", borderRadius: 8 }}>BETA</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button onClick={() => setAboutOpen(o => !o)} aria-expanded={aboutOpen} style={tbBtn(c)}>About</button>
          <button onClick={() => setGuideOpen(true)} aria-haspopup="dialog" style={tbBtn(c)}>Guide</button>
          <button onClick={() => setDark(!dark)} aria-label="Toggle dark mode" style={{ width: 32, height: 32, border: `1px solid ${c.line}`, background: c.surface, borderRadius: 4, color: c.ink2, cursor: "pointer", fontSize: 13 }}>
            {dark ? "☀" : "☾"}
          </button>
        </div>
      </header>

      {aboutOpen && (
        <div style={{ background: c.ink, color: c.bg, borderBottom: `1px solid ${c.line}` }}>
          <div style={{ padding: "24px 20px" }}>
            <p style={{ margin: 0, fontSize: 14.5, lineHeight: 1.8, fontFamily: SERIF, fontStyle: "italic", fontWeight: 400 }}>
              ReviewSeed builds systematic and scoping review search strings across PubMed, PubMed Central, ClinicalTrials.gov, and ERIC.
              Search or paste citations to harvest each source's real controlled vocabulary and keywords, explore MeSH or
              the ERIC Thesaurus directly (synonyms, scope notes, broader/narrower hierarchy), then assemble a Boolean or
              ten-framework (PICO, PECO, SPIDER, PCC, and more) search string in the target database's own syntax. All
              calls go through the MCP server to each database's public API — no data is stored.
            </p>
          </div>
        </div>
      )}

      <main style={{ padding: "20px 18px 32px" }}>
        {/* Source switcher */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", marginBottom: 14 }}>
          <SectionLabel c={c}>01 — Find records</SectionLabel>
          {segmented(c, source, setSource, [{ k: "pubmed", l: "PubMed" }, { k: "pmc", l: "PMC" }, { k: "trials", l: "Trials" }, { k: "eric", l: "ERIC" }])}
        </div>

        {/* Mode tabs — underline style, matching the site */}
        <div style={{ display: "flex", gap: 0, marginBottom: 16, borderBottom: `1px solid ${c.line}` }}>
          {([["search", "Search"], ["advanced", "Advanced"], ["paste", "Paste"], ["vocab", source === "eric" ? "Thesaurus" : "MeSH"]] as [Mode, string][]).map(([m, label]) => (
            <button key={m} onClick={() => setMode(m)} aria-current={mode === m ? "page" : undefined}
              style={{ padding: "9px 0", marginRight: 16, background: "none", border: "none", fontSize: 13, fontFamily: SANS, cursor: "pointer", color: mode === m ? c.ink : c.ink3, fontWeight: mode === m ? 500 : 400, borderBottom: mode === m ? `1.5px solid ${m === "advanced" ? c.adv : c.accent}` : "1.5px solid transparent", marginBottom: -1, letterSpacing: 0.1 }}>
              {label}
            </button>
          ))}
        </div>

        <div style={{ marginBottom: 20 }}>
          {mode === "search" && (
            <div>
              <input value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => e.key === "Enter" && doSearch(1)}
                placeholder={source === "eric" ? "e.g. reading intervention elementary" : source === "trials" ? "e.g. asthma inhaled corticosteroid" : source === "pmc" ? 'e.g. "Edinburgh Postnatal Depression Scale"[body] AND "fathers"[tiab]' : "e.g. burnout clinicians mindfulness"}
                aria-label={`Search ${SOURCE_LABEL[source]}`} style={inputStyle(c)} />
              {source === "pmc" && (
                <p style={{ margin: "8px 0 0", fontSize: 11.5, color: c.ink3, lineHeight: 1.5 }}>
                  PubMed Central searches the full text of articles. Tag each term: <span style={{ fontFamily: MONO }}>[body]</span> for anywhere in the article, <span style={{ fontFamily: MONO }}>[tiab]</span> for title and abstract. A term with no tag is also searched in reference lists.
                </p>
              )}
              <button onClick={() => doSearch(1)} disabled={loading || !query.trim()} style={{ ...primaryBtn(c, loading || !query.trim()), marginTop: 12, width: "100%" }}>
                {loading ? "Searching…" : `Search ${SOURCE_LABEL[source]}`}
              </button>
            </div>
          )}
          {mode === "advanced" && (
            <AdvancedSearch c={c} source={source} loading={loading}
              onRun={async q => { setQuery(q); setLoading(true); setSelected(new Set()); try { applyResult(await callTool("reviewseed_search", { source, query: q, page: 1, pageSize: 10 }), { source, query: q }); setPage(1); } catch { setError("Search failed."); } setLoading(false); }}
              onAddToPool={q => addToPool("query", q, { from: "advanced" })} />
          )}
          {mode === "paste" && (
            <div>
              <textarea value={pasteText} onChange={e => setPasteText(e.target.value)} rows={6}
                placeholder="Paste a reference list. PMID: 30567716 / PMC13875383 / EJ1234567 / NCT01234567 / 10.1007/s10459-018-9865-9 — or plain text references."
                aria-label="Paste citations"
                style={{ width: "100%", padding: "10px 12px", background: c.surface, border: `1px solid ${c.line}`, borderRadius: 4, fontSize: 12, color: c.ink, fontFamily: MONO, boxSizing: "border-box", lineHeight: 1.55, resize: "none" }} />
              <button onClick={doLookup} disabled={loading || !pasteText.trim()} style={{ ...primaryBtn(c, loading || !pasteText.trim()), marginTop: 12 }}>
                {loading ? "Looking up…" : "Look Up Citations"}
              </button>
            </div>
          )}
          {mode === "vocab" && <VocabExplorer c={c} source={source} pool={pool} onAddKeyword={t => addToPool("keyword", t, { from: "vocab" })} onAddVocab={t => addToPool("vocab", t, { from: "vocab" })} />}

          {error && <div role="alert" style={{ marginTop: 10, padding: "8px 12px", background: c.errorBg, borderRadius: 3, color: c.error, fontSize: 12, fontWeight: 500 }}>{error}</div>}
          {fullTextNote && <div role="status" style={{ marginTop: 10, padding: "8px 12px", background: c.chipBg, border: `1px solid ${c.line}`, borderRadius: 3, color: c.ink, fontSize: 12, fontWeight: 500 }}>{fullTextNote}</div>}
          {mode === "paste" && unmatched && <UnmatchedNotice c={c} report={unmatched} />}
        </div>

        {mode !== "vocab" && articles.length === 0 && !loading && (
          <div style={{ padding: "48px 20px", textAlign: "center", border: `1px dashed ${c.line}`, borderRadius: 4, background: c.surface, marginBottom: 24 }}>
            <div style={{ color: c.ink3, fontSize: 11, marginBottom: 12, fontFamily: MONO, letterSpacing: 0.5 }}>no_records_loaded</div>
            <div style={{ fontFamily: SERIF, fontSize: 16, color: c.ink2, maxWidth: 440, margin: "0 auto", lineHeight: 1.55, fontWeight: 400 }}>
              Search {SOURCE_LABEL[source]}, use Advanced Search with field-specific queries, {source === "trials" ? "paste trial IDs or references" : "paste a reference list"}, or browse the {source === "eric" ? "ERIC Thesaurus" : "MeSH vocabulary"} to begin building your term pool.
            </div>
          </div>
        )}

        {mode !== "vocab" && articles.length > 0 && (
          <section style={{ marginBottom: 24 }}>
            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 12, flexWrap: "wrap", gap: 8 }}>
              <div style={{ fontFamily: SERIF, fontSize: 17, fontWeight: 500, color: c.ink }}>{snowball ? "Snowball candidates" : fullText ? "What full text adds" : "Results"} <span style={{ fontFamily: SANS, fontWeight: 400, fontSize: 12.5, color: c.ink3 }}>({total} total · {selected.size} selected)</span></div>
              <div style={{ display: "flex", gap: 8 }}>
                <button onClick={() => setSelected(new Set(articles.map(a => a.pmid)))} style={tbBtn(c)}>Select All</button>
                <button onClick={() => setSelected(new Set())} style={tbBtn(c)}>Clear</button>
                <button onClick={harvestSelected} disabled={!selected.size}
                  style={{ fontSize: 12, padding: "6px 14px", background: selected.size ? c.ink : c.line, color: c.surface, border: "none", borderRadius: 4, cursor: selected.size ? "pointer" : "not-allowed", fontWeight: 500, fontFamily: SANS, letterSpacing: 0.2 }}>
                  Harvest from {selected.size}
                </button>
                {(source === "pubmed" || source === "pmc") && (
                  <button onClick={doSnowball} disabled={!selected.size || loading}
                    title={selected.size > SNOWBALL_SEEDS ? `Finds the PubMed records these cite and the ones that cite them. Only the first ${SNOWBALL_SEEDS} ticked records are used.` : "Finds the PubMed records these cite and the ones that cite them"}
                    style={{ ...tbBtn(c), cursor: selected.size && !loading ? "pointer" : "not-allowed", opacity: selected.size && !loading ? 1 : 0.5 }}>
                    Snowball from {Math.min(selected.size, SNOWBALL_SEEDS)}
                  </button>
                )}
              </div>
            </div>
            {snowball && <SnowballNotice c={c} report={snowball.report} onBack={snowball.back ? backToSeeds : null} />}
            {fullText && <FullTextNotice c={c} report={fullText.report} onBack={fullText.back ? backFromFullText : null} fetchAll={fetchAllFullText} />}
            {articles.some(isPulled) && (
              <div role="status" style={{ marginBottom: 12, padding: "8px 12px", background: c.errorBg, color: c.error, borderRadius: 3, fontSize: 12, fontWeight: 500, lineHeight: 1.5 }}>
                {pulledSummary(articles)}{mode === "paste" && !snowball ? " A lookup leaves such records unticked; tick one by hand to harvest or export it." : " Each is marked below."}
              </div>
            )}
            {/* A PubMed Central count is never the whole picture */}
            {source === "pmc" && !snowball && (
              <p style={{ margin: "0 0 12px", fontSize: 11.5, color: c.ink2, lineHeight: 1.5 }}>{PMC_COVERAGE_NOTE}</p>
            )}
            {/* No badges on these sources means "not checked", not "none retracted" */}
            {flagCoverageNote(source) && (
              <p style={{ margin: "0 0 12px", fontSize: 11.5, color: c.ink3, lineHeight: 1.5 }}>{flagCoverageNote(source)}</p>
            )}
            {citationsNote && !snowball && !fullText && (
              <p role="status" style={{ margin: "0 0 12px", fontSize: 11.5, color: c.ink3, lineHeight: 1.5 }}>{citationsNote}</p>
            )}
            <ExportBar c={c} records={articles.filter(a => selected.has(a.pmid))} source={source} />
            {articles.map(a => {
              const sel = selected.has(a.pmid);
              return (
                <div key={a.pmid} onClick={() => setSelected(p => { const n = new Set(p); n.has(a.pmid) ? n.delete(a.pmid) : n.add(a.pmid); return n; })}
                  role="checkbox" aria-checked={sel} tabIndex={0}
                  style={{ border: `1px solid ${sel ? c.accent : c.line}`, borderRadius: 4, padding: "12px 14px", marginBottom: 8, cursor: "pointer", background: sel ? c.accentSoft : c.surface }}>
                  <div style={{ fontFamily: SERIF, fontSize: 14.5, fontWeight: 500, color: c.ink, marginBottom: 3, lineHeight: 1.4, letterSpacing: -0.1 }}>
                    {recordFlags(a).map(f => (
                      <span key={f.kind} title={f.message} style={{ display: "inline-block", verticalAlign: 2, marginRight: 8, padding: "1px 6px", borderRadius: 3, fontFamily: SANS, fontSize: 11, fontWeight: 600, letterSpacing: 0.3, textTransform: "uppercase", background: f.tone === "bad" ? c.errorBg : c.ctSoft, color: f.tone === "bad" ? c.error : c.ct, border: `1px solid ${f.tone === "bad" ? c.error : c.ct}` }}>{f.label}</span>
                    ))}
                    {a.title}
                  </div>
                  <div style={{ fontSize: 11.5, color: c.ink3, marginBottom: 6, fontFamily: SANS }}>
                    {a.authors.slice(0, 3).map((name, i) => (
                      <span key={`${name}${i}`}>
                        {i > 0 && ", "}
                        <button onClick={e => { e.stopPropagation(); doAuthorSearch(name); }} style={{ background: "none", border: "none", padding: 0, color: c.ink3, textDecoration: "underline", cursor: "pointer", fontSize: 11.5, fontFamily: SANS }}>{name}</button>
                      </span>
                    ))}
                    {a.authors.length > 3 && ", et al."}
                    {" "}· {a.journal}{a.year ? ` (${a.year})` : ""} · {a.pmid}{a.pubmedId ? ` · PMID ${a.pubmedId}` : ""}{a.ctStatus ? ` · ${a.ctStatus}` : ""}
                    {typeof a.citations === "number" && !snowball?.report.links[a.pmid] && (
                      <span title="OpenAlex's count of works citing this record. Other indexes count differently.">{" "}· {citationsInWords(a.citations)}</span>
                    )}
                    {passageTerms.length > 0 && (
                      <>{" "}· <button type="button" onClick={e => { e.stopPropagation(); void togglePassages(a.pmid); }} aria-expanded={!!passages[a.pmid]}
                        title="Reads this article in PubMed Central and shows where the search's full-text keywords matched"
                        style={{ background: "none", border: "none", padding: 0, color: c.accent, textDecoration: "underline", cursor: "pointer", fontSize: 11.5, fontFamily: SANS }}>
                        {passages[a.pmid] ? "Hide where it matched" : "Where it matched"}
                      </button></>
                    )}
                  </div>
                  {passages[a.pmid] && <PassagesBox c={c} view={passages[a.pmid]} />}
                  {snowball?.report.links[a.pmid] && (
                    <div style={{ fontSize: 11.5, color: c.accent, marginBottom: 6, fontFamily: SANS, fontWeight: 500 }}>
                      {snowball.report.links[a.pmid].text.replace(/^./, ch => ch.toUpperCase())}
                      <span style={{ color: c.ink3, fontWeight: 400 }}
                        title="OpenAlex's count of works citing this record, read with the citation links. Other indexes count differently.">
                        {" "}· {citationsInWords(snowball.report.links[a.pmid].citations)}
                      </span>
                      {snowball.report.links[a.pmid].note && (
                        <div style={{ color: c.ink3, fontWeight: 400, marginTop: 2 }}>{snowball.report.links[a.pmid].note}</div>
                      )}
                    </div>
                  )}
                  {(a.keywords.length > 0 || a.mesh.length > 0 || a.eric.length > 0) && (
                    <div onClick={e => e.stopPropagation()} style={{ display: "flex", flexWrap: "wrap" }}>
                      {a.keywords.map(t => <Chip key={t} c={c} term={t} type="keyword" selected={pool.keywords.includes(t)} onClick={() => addToPool("keyword", t, { from: "seed", ids: [a.pmid] })} />)}
                      {a.mesh.map(t => <Chip key={t} c={c} term={t} type="mesh" selected={pool.mesh.includes(t)} onClick={() => addToPool("vocab", t, { from: "seed", ids: [a.pmid] })} />)}
                      {a.eric.map(t => <Chip key={t} c={c} term={t} type="eric" selected={pool.eric.includes(t)} onClick={() => addToPool("vocab", t, { from: "seed", ids: [a.pmid] })} />)}
                    </div>
                  )}
                </div>
              );
            })}
            {fullText && (
              <div style={{ display: "flex", gap: 4, alignItems: "center", marginTop: 8 }}>
                <button onClick={() => fullTextPageTo(page - 1)} disabled={page <= 1 || loading} style={{ padding: "4px 10px", border: `1px solid ${c.line}`, borderRadius: 3, background: c.surface, color: c.ink2, cursor: page > 1 ? "pointer" : "default", fontFamily: SANS, fontSize: 12 }}>← Prev</button>
                <span style={{ fontSize: 11.5, padding: "0 4px", color: c.ink3, fontFamily: MONO }}>p.{page} of {Math.max(1, Math.ceil(total / FULL_TEXT_PAGE))}</span>
                <button onClick={() => fullTextPageTo(page + 1)} disabled={page * FULL_TEXT_PAGE >= total || loading} style={{ padding: "4px 10px", border: `1px solid ${c.line}`, borderRadius: 3, background: c.surface, color: c.ink2, cursor: page * FULL_TEXT_PAGE < total ? "pointer" : "default", fontFamily: SANS, fontSize: 12 }}>Next →</button>
              </div>
            )}
            {mode === "search" && !snowball && !fullText && (
              <div style={{ display: "flex", gap: 4, alignItems: "center", marginTop: 8 }}>
                <button onClick={() => doSearch(page - 1)} disabled={page <= 1 || loading} style={{ padding: "4px 10px", border: `1px solid ${c.line}`, borderRadius: 3, background: c.surface, color: c.ink2, cursor: page > 1 ? "pointer" : "default", fontFamily: SANS, fontSize: 12 }}>← Prev</button>
                <span style={{ fontSize: 11.5, padding: "0 4px", color: c.ink3, fontFamily: MONO }}>p.{page}{page >= 5 ? " (max)" : ""}</span>
                <button onClick={() => doSearch(page + 1)} disabled={page >= 5 || loading} style={{ padding: "4px 10px", border: `1px solid ${c.line}`, borderRadius: 3, background: c.surface, color: c.ink2, cursor: page < 5 ? "pointer" : "default", fontFamily: SANS, fontSize: 12 }}>Next →</button>
              </div>
            )}
          </section>
        )}

        <section>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", marginBottom: 10 }}>
            <SectionLabel c={c}>04 — Build the search string</SectionLabel>
            {segmented(c, tab === "harvest" ? "harvest" : tab, (t: Tab) => setTab(t), [{ k: "harvest" as Tab, l: `Pool${totalHarvested ? ` (${totalHarvested})` : ""}` }, { k: "boolean" as Tab, l: "Boolean" }, { k: "framework" as Tab, l: "Framework" }])}
          </div>
          {tab === "harvest" && (
            totalHarvested === 0 ? (
              <div style={{ padding: "32px 20px", textAlign: "center", border: `1px dashed ${c.line}`, borderRadius: 4, fontSize: 13, color: c.ink3, fontStyle: "italic" }}>
                Your pool is empty. Harvest terms from records above, or use the vocabulary tab to add headings directly.
              </div>
            ) : (
              <>
                {pool.keywords.length > 0 && <div style={{ marginBottom: 14 }}><div style={{ fontSize: 9.5, fontFamily: MONO, color: c.ink3, letterSpacing: 0.4, textTransform: "uppercase", marginBottom: 4 }}>Keywords ({pool.keywords.length})</div><div style={{ display: "flex", flexWrap: "wrap" }}>{pool.keywords.map(t => <Chip key={t} c={c} term={t} type="keyword" field={kwFields[t]} onFieldChange={setField} fullText={source === "pmc"} onRemove={t => setPool(p => ({ ...p, keywords: p.keywords.filter(x => x !== t) }))} />)}</div></div>}
                {pool.mesh.length > 0 && (
                  <div style={{ marginBottom: 14 }}>
                    <div style={{ fontSize: 9.5, fontFamily: MONO, color: c.ink3, letterSpacing: 0.4, textTransform: "uppercase", marginBottom: 4 }}>MeSH Headings ({pool.mesh.length})</div>
                    <div style={{ display: "flex", flexWrap: "wrap" }}>
                      {pool.mesh.map(t => (
                        <Chip key={t} c={c} term={t} type="mesh"
                          onDetails={() => showSynonyms(t, "mesh")} detailsOpen={synPanel?.term === t && synPanel?.vocab === "mesh"}
                          onRemove={t => setPool(p => ({ ...p, mesh: p.mesh.filter(x => x !== t) }))} />
                      ))}
                    </div>
                    {synPanel?.vocab === "mesh" && <SynPanel c={c} panel={synPanel} expanded={synExpanded} setExpanded={setSynExpanded} pool={pool} onAddKeyword={addKeyword} onAddVocab={addVocabTerm} />}
                  </div>
                )}
                {pool.eric.length > 0 && (
                  <div style={{ marginBottom: 14 }}>
                    <div style={{ fontSize: 9.5, fontFamily: MONO, color: c.ink3, letterSpacing: 0.4, textTransform: "uppercase", marginBottom: 4 }}>ERIC Descriptors ({pool.eric.length})</div>
                    <div style={{ display: "flex", flexWrap: "wrap" }}>
                      {pool.eric.map(t => (
                        <Chip key={t} c={c} term={t} type="eric"
                          onDetails={() => showSynonyms(t, "eric")} detailsOpen={synPanel?.term === t && synPanel?.vocab === "eric"}
                          onRemove={t => setPool(p => ({ ...p, eric: p.eric.filter(x => x !== t) }))} />
                      ))}
                    </div>
                    {synPanel?.vocab === "eric" && <SynPanel c={c} panel={synPanel} expanded={synExpanded} setExpanded={setSynExpanded} pool={pool} onAddKeyword={addKeyword} onAddVocab={addVocabTerm} />}
                  </div>
                )}
                {([["queries", "PubMed advanced snippets"], ["pmcQueries", "PubMed Central advanced snippets"], ["ericQueries", "ERIC advanced snippets"], ["ctQueries", "Trials advanced snippets"]] as [keyof Pool, string][]).map(([key, label]) => (pool[key] ?? []).length > 0 && (
                  <div key={key} style={{ marginBottom: 14 }}>
                    <div style={{ fontSize: 9.5, fontFamily: MONO, color: c.ink3, letterSpacing: 0.4, textTransform: "uppercase", marginBottom: 4 }}>{label} ({(pool[key] ?? []).length})</div>
                    <div style={{ display: "flex", flexWrap: "wrap" }}>{(pool[key] ?? []).map((t: string) => <Chip key={t} c={c} term={t} type="query" onRemove={r => setPool(p => ({ ...p, [key]: (p[key] ?? []).filter((x: string) => x !== r) }))} />)}</div>
                  </div>
                ))}
              </>
            )
          )}
          {tab === "boolean" && (totalHarvested === 0 ? <p style={{ fontSize: 13, color: c.ink3, fontStyle: "italic" }}>Harvest some terms first.</p> : <BooleanBuilder c={c} source={source} pool={pool} kwFields={kwFields} onFieldChange={setField} onFullText={doFullText} fullTextBusy={fullTextBusy} />)}
          {tab === "framework" && (totalHarvested === 0 ? <p style={{ fontSize: 13, color: c.ink3, fontStyle: "italic" }}>Harvest some terms first, then drag them into a framework's buckets here.</p> : <FrameworkBuilder c={c} source={source} pool={pool} kwFields={kwFields} onFullText={doFullText} fullTextBusy={fullTextBusy} />)}
        </section>
      </main>

      <footer style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap", padding: "16px 18px 24px", borderTop: `1px solid ${c.line}`, fontSize: 11, color: c.ink3, fontFamily: SANS }}>
        <span>ReviewSeed MCP App · queries PubMed, PubMed Central, ClinicalTrials.gov, and ERIC's public APIs directly · no data is stored</span>
        {/* The panel is long, so folding it should not mean scrolling back up */}
        <button type="button" onClick={hideFromFoot} aria-label="Hide this panel" style={tbBtn(c)}>▴ Hide</button>
      </footer>
      </div>
    </div>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<ReviewSeed />);
