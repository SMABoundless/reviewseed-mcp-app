import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

import { ericThesaurusDetails, ericThesaurusSearch, ERIC_THESAURUS_EDITION, ericThesaurusAll } from "./server/eric-thesaurus.js";
import {
  CT_ADV_FIELDS, ctAssembleTerm, ctAuthorSearch, ctLookup, ctSearch,
} from "./server/trials.js";
import {
  ERIC_ADV_FIELDS, ericAssembleTerm, ericAuthorSearch, ericLookup, ericSearch,
} from "./server/eric.js";
import { withMatchedVia } from "./server/match.js";
import { isSlowLookup, meshDescriptorId, meshHistory, meshVocabDetails, meshVocabSearch, SLOW_LOOKUP_NOTICE } from "./server/mesh.js";
import { buildTranslationMatrix, PLATFORMS } from "./server/translate.js";
import { lintQuery } from "./server/lint.js";
import { applyHedge, getHedge, HEDGE_CAVEAT, HEDGES, hedgesFor } from "./server/hedges.js";
import { buildReceipt, diffReceipts } from "./server/receipt.js";
import { buildSearchProtocol, buildTermYield, type TermSources } from "./server/protocol.js";
import { prismaCounts } from "./server/export.js";
import { buildExportFile } from "./server/export-file.js";
import { ET_AL } from "./server/author-names.js";
import { withFlags } from "./server/flags.js";
import { withCitations } from "./server/citations.js";
import { runSnowball, SNOWBALL_DEFAULT_CITATIONS, SNOWBALL_MAX_CITATIONS, SNOWBALL_MAX_SEEDS, SNOWBALL_MAX_SHOWN } from "./server/snowball-run.js";
import { buildDriftReport } from "./server/drift.js";
import { buildQueryVariants, leaveOneOutVariants } from "./server/variants.js";
import { buildCrosswalkReport, crosswalkCandidates } from "./server/crosswalk.js";
import {
  PUBMED_FIELDS, pubmedAssembleTerm, pubmedAuthorSearch, pubmedLookup, pubmedSearch,
} from "./server/pubmed.js";
import {
  PMC_COVERAGE_NOTE, PMC_FIELDS, pmcArticleUrl, pmcArticleXml, pmcAssembleTerm, pmcAuthorSearch, pmcLookup, pmcSearch, pmcSearchUrl, toPmcid,
} from "./server/pmc.js";
import { fullTextTermsIn, jatsPassages, passagesNote, PASSAGES_PER_TERM } from "./server/passages.js";
import { buildBooleanQuery, buildFrameworkQuery, FRAMEWORKS, isFullyWrapped, matrixCellQuery, restrictToIds, sourceQueries } from "./server/query.js";
import { fullTextCautions, fullTextFields, fullTextMethods, fullTextSummary, type FullTextFacts } from "./server/full-text.js";
import { compareFullText, fullTextPage, HistoryExpired, type FullTextComparison } from "./server/full-text-run.js";
import type { Article, Source } from "./server/types.js";
import { Questions } from "./server/upstream.js";
import { viewSettings, withViewSettings } from "./server/view-settings.js";
import { INSTRUCTIONS } from "./server/instructions.js";

// When compiled, server.js lives inside dist/ alongside mcp-app.html
const DIST_DIR = import.meta.dirname.endsWith("dist")
  ? import.meta.dirname
  : path.join(import.meta.dirname, "dist");
const RESOURCE_URI = "ui://reviewseed/mcp-app.html";
const SERVER_VERSION = "2.0.0-beta.5";
// Every tool only reads: none writes, deletes or sends anything anywhere. The
// split is whether it reaches an outside API (PubMed, PubMed Central, NLM,
// ERIC, ClinicalTrials.gov) or works purely on what it was given.
const READS_REMOTE = { readOnlyHint: true, openWorldHint: true } as const;
const READS_LOCAL = { readOnlyHint: true, openWorldHint: false } as const;
const SOURCES = ["pubmed", "pmc", "eric", "trials"] as const;
const SOURCE_LABEL: Record<Source, string> = { pubmed: "PubMed", pmc: "PubMed Central", eric: "ERIC", trials: "ClinicalTrials.gov" };
const SOURCE_HINT = "Which database: pubmed, pmc (PubMed Central, the only one that searches full text), eric or trials (ClinicalTrials.gov)";

/** One page of results from whichever source. */
const runSearch = (source: Source, query: string, page: number, pageSize: number) =>
  source === "eric" ? ericSearch(query, page, pageSize)
  : source === "trials" ? ctSearch(query, page, pageSize)
  : source === "pmc" ? pmcSearch(query, page, pageSize)
  : pubmedSearch(query, page, pageSize);

/**
 * What must travel with any PubMed Central count or list: how little of
 * PubMed it holds, and the same search on PMC's own site. Other sources pass
 * through untouched.
 */
function withPmcNotes<R extends object>(source: Source, result: R, query?: string): R {
  if (source !== "pmc") return result;
  return { ...result, coverageNote: PMC_COVERAGE_NOTE, ...(query?.trim() ? { openInPmc: pmcSearchUrl(query) } : {}) };
}

const sourceEnum = z.enum(SOURCES);
const poolSchema = z.object({
  keywords: z.array(z.string()).default([]),
  mesh: z.array(z.string()).default([]),
  eric: z.array(z.string()).default([]),
  queries: z.array(z.string()).default([]),
  ericQueries: z.array(z.string()).default([]),
  ctQueries: z.array(z.string()).default([]),
  pmcQueries: z.array(z.string()).default([]).describe("PubMed Central advanced-search snippets; PubMed's go in `queries`, since PMC lacks several PubMed field tags"),
});
// One shared vocabulary of 5 field tags across all four sources — NOT a
// per-source field list. Each adapter re-translates the same tag into its
// own native syntax: pubmed and pmc emit "[tag]"; eric maps ti->title:/ab->description:/
// all->bare/tiab->title+description OR; trials maps ti->AREA[BriefTitle],
// anything else->bare (Essie's default search already spans title+summary+conditions).
// `body` is full text, which only pmc can search; the others fall back to tiab.
const KW_FIELD_TAGS = "tiab (title/abstract), ti (title only), ab (abstract only — searched as tiab on PubMed and PubMed Central, which have no abstract-only field; no-op for trials), " +
  "body (full text — PubMed Central only; searched as tiab elsewhere), all (no field restriction; on PubMed Central this also searches reference lists)";
const kwFieldsSchema = z.record(z.string(), z.string()).default({});
// A framework and the terms placed in its buckets. Tools that rebuild a query
// from a pool take this so a multi-concept question keeps its structure (OR
// within a bucket, AND across buckets) instead of being flattened to one OR.
const frameworkSpecSchema = z.object({
  key: z.string().describe("One of the FRAMEWORKS keys, e.g. PICO, PECO, SPIDER, PCC, Custom"),
  buckets: z.record(z.string(), z.array(z.string())).describe("Bucket key -> term labels placed in that bucket"),
});
const FRAMEWORK_HINT =
  "Pass the same `framework` you gave reviewseed_assemble_query whenever the question has more than one concept. " +
  "Without it the pool is treated as ONE concept and every term is OR'd together.";

// Record lists are the most expensive thing this server returns: a full PubMed
// record is ~2,400 characters and a full trial record ~5,000, most of it
// abstract. A model that is harvesting terms or checking what a query finds
// needs the title and the indexing, not the abstract — so every record-returning
// tool takes `detail`. "full" stays the default because the inline UI hydrates
// itself from these same results and shows abstracts.
const detailSchema = z.enum(["full", "brief"]).default("full").describe(
  "\"brief\" drops abstracts and shortens author lists to the first three — roughly a quarter of the size, with " +
  "titles, ids, MeSH headings / ERIC descriptors and keywords intact. Prefer it when working headlessly: scanning " +
  "what a query finds, or harvesting vocabulary. Use \"full\" (default) when you need to read abstracts, or to export: " +
  "an export can only hold the authors its records carry.",
);
const BRIEF_NOTE = "Brief records: abstracts omitted, author lists cut to three. Repeat with detail \"full\", or pass specific ids to reviewseed_lookup, to read abstracts.";
// A paper can carry over a thousand authors, and a page of those would flood a
// conversation. The ceiling is high enough that few records meet it, and a cut
// list says so: it ends in "et al.", which exports report.
const MAX_REPLY_AUTHORS = 100;
const firstAuthors = (authors: string[], max: number): string[] =>
  authors.length > max ? [...authors.slice(0, max), ET_AL] : authors;
function briefArticles<T extends Article>(articles: T[]): T[] {
  return articles.map(a => ({
    ...a,
    abstract: "",
    authors: firstAuthors(a.authors, 3),
  }));
}
/** Apply `detail` to any result carrying an `articles` array. */
function withDetail<R extends { articles: Article[] }>(r: R, detail: "full" | "brief"): R | (R & { detail: "brief"; note: string }) {
  return detail === "brief" ? { ...r, articles: briefArticles(r.articles), detail: "brief" as const, note: BRIEF_NOTE }
    : { ...r, articles: r.articles.map(a => ({ ...a, authors: firstAuthors(a.authors, MAX_REPLY_AUTHORS) })) };
}

function textResult(payload: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(payload) }] };
}
function errorResult(e: unknown) {
  return textResult({ error: e instanceof Error ? e.message : String(e) });
}

export function createServer(): McpServer {
  const server = new McpServer({ name: "ReviewSeed", version: SERVER_VERSION }, { instructions: INSTRUCTIONS });

  // ── Trigger tool — Claude calls this to open the UI ──────────────────────────
  registerAppTool(
    server,
    "reviewseed_open",
    {
      title: "Open ReviewSeed",
      description:
        "Opens the ReviewSeed interface for building systematic review and scoping review search strings across " +
        "PubMed, PubMed Central (full text), ClinicalTrials.gov, and ERIC. Use when the user wants to search one of these databases, explore " +
        "the MeSH or ERIC Thesaurus vocabulary (synonyms, scope notes, broader/narrower hierarchy), harvest MeSH " +
        "headings/keywords/descriptors from articles, or build a Boolean or framework-structured (PICO, PECO, " +
        "SPIDER, PCC, and 6 others) search string.",
      inputSchema: z.object({
        source: sourceEnum.optional().describe("Pre-select a source (defaults to PubMed) instead of opening blank"),
        query: z.string().optional().describe("Pre-fill and immediately run this search — opens straight to results instead of a blank panel"),
      }),
      annotations: READS_LOCAL,
      _meta: { ui: { resourceUri: RESOURCE_URI } },
    },
    async ({ source, query }) => ({
      content: [{
        type: "text" as const,
        text: [
          query
            ? `ReviewSeed is open, searching ${SOURCE_LABEL[source ?? "pubmed"]} for "${query}".`
            : "ReviewSeed is open — four sources (PubMed, PubMed Central, ClinicalTrials.gov, ERIC), a MeSH/ERIC vocabulary explorer, " +
              "and ten search-strategy frameworks (PICO, PICOS, PECO, SPICE, CIMO, SPIDER, PICo, PCC, ECLIPSE, PIRD) " +
              "plus a Custom builder.",
          "",
          "If the UI did not render inline, call these tools directly instead — no UI required:",
          "  reviewseed_search / reviewseed_lookup / reviewseed_advanced_search — find records (these also render inline as the interactive picker when the UI is available)",
          "  reviewseed_vocab_search / reviewseed_vocab_details — explore MeSH or ERIC Thesaurus terms",
          "  reviewseed_author_search — everything a given author published",
          "  reviewseed_compare_queries — run 2-6 query variants at once and diff counts/unique records",
          "  reviewseed_assemble_query — build a Boolean or framework (PICO/PECO/...) string from a term pool, headlessly",
        ].join("\n"),
      }],
    }),
  );

  // ── Search — shares reviewseed_open's resourceUri (SDK-documented pattern:
  // multiple tools can open/refresh the same app instance). When the UI is
  // available, calling this directly renders the interactive result picker
  // instead of flat JSON; the panel reads this call's own arguments/result
  // via app.ontoolinput/ontoolresult to hydrate itself. Still fully usable
  // headlessly — the JSON below is always returned regardless of rendering. ──
  registerAppTool(
    server,
    "reviewseed_search",
    {
      title: "Search ReviewSeed",
      description: "Search PubMed, PubMed Central, ClinicalTrials.gov, or ERIC and return record metadata including MeSH headings/ERIC descriptors and keywords. " +
        "PubMed Central (source \"pmc\") is the only one that searches full text: tag a term [body] to find it anywhere in an article, [tiab] for title and abstract. " +
        "Always give a PubMed Central term a field tag, since an untagged term is also searched in reference lists, and do not reuse PubMed's [pt], [ab] or [ot] there: " +
        "PubMed Central reads a tag it does not have as All Fields without saying so (reviewseed_lint_query names them). " +
        "A PubMed Central record's `pmid` is its PMCID; `pubmedId` holds its PMID when it is also in PubMed. Pass on `coverageNote` with any PubMed Central count. " +
        "PubMed and PubMed Central records carry `citations`, their citation count in OpenAlex (also in reviewseed_advanced_search, reviewseed_author_search " +
        "and reviewseed_lookup): name OpenAlex when quoting one, since other indexes count differently, and do not rank records by it for a review. " +
        "`citationsNote` says why counts are missing, when they are. " +
        "Renders as an interactive result picker when the UI is available.",
      inputSchema: z.object({
        source: sourceEnum.describe(SOURCE_HINT),
        query: z.string().describe(
          "Search query, in the syntax of the chosen source. Trailing-* truncation (e.g. \"teen*\") is verified to " +
          "expand correctly on PubMed, PubMed Central and ERIC (Solr honors it). It does NOT work as truncation on ClinicalTrials.gov " +
          "— Essie's query.term treats \"*\" as a literal character, so a truncated term returns far FEWER matches " +
          "than the bare word (verified: \"diabet*\" → ~76 studies vs. \"diabetes\" → ~35,000). For Trials, search the " +
          "bare term instead of truncating.",
        ),
        page: z.number().int().min(1).max(5).default(1).describe("Page number (1-indexed, max 5)"),
        pageSize: z.number().int().min(1).max(25).default(10).describe("Results per page"),
        matchTerms: z.array(z.string()).optional().describe(
          "Pool terms this query was built from (e.g. the OR'd terms in a Boolean/framework string). When given, " +
          "each result gets a `matchedVia` array — the subset of these terms actually found in that record (MeSH/" +
          "descriptor/keyword exact match, or a whole word or phrase in the title, the abstract or an author " +
          "keyword) — instead of leaving you to cross-reference the full descriptor list by hand to see why it " +
          "matched. Give a truncated term with its asterisk (\"acceptab*\"), as it stands in the query: it is then " +
          "credited to any word that begins with it, where the bare stem \"acceptab\" matches only that exact word. " +
          "On PubMed Central a term searched in full text can match in the article body, which ReviewSeed does not read: " +
          "an empty `matchedVia` there means the term is not in the title, abstract or indexing.",
        ),
        detail: detailSchema,
      }),
      annotations: READS_REMOTE,
      _meta: { ui: { resourceUri: RESOURCE_URI } },
    },
    async ({ source, query, page, pageSize, matchTerms, detail }) => {
      try {
        const r = await runSearch(source, query, page, pageSize);
        // matchedVia is computed on the full record (it reads the abstract), then trimmed.
        return textResult(withPmcNotes(source, withDetail(withFlags(await withCitations({ ...r, articles: withMatchedVia(r.articles, matchTerms) })), detail), query));
      } catch (e) { return errorResult(e); }
    },
  );

  // ── Lookup (paste citations) — same shared-resourceUri pattern as search ──
  registerAppTool(
    server,
    "reviewseed_lookup",
    {
      title: "Look up ReviewSeed citations",
      description: "Look up records by pasted text containing PMIDs/DOIs (PubMed), PMCIDs/PMIDs/DOIs (PubMed Central: an article it does not hold is reported as not found), EJ/ED accession numbers (ERIC), or NCT ids (ClinicalTrials.gov); title text is a best-effort fallback for all four. When part of the list produced no record, the result carries `unmatched` — each entry is `not-found` (an identifier the source has no record for), `unrecognised` (no identifier this source accepts, and no title match), or `unchecked` (the request for it failed, which says nothing about whether the record exists: look it up again) — plus `unmatchedSummary`. Pass those on: a reference list that silently comes back short is the failure this guards against. Renders as an interactive result picker when the UI is available.",
      inputSchema: z.object({
        source: sourceEnum,
        text: z.string().describe("Pasted reference list"),
        detail: detailSchema,
      }),
      annotations: READS_REMOTE,
      _meta: { ui: { resourceUri: RESOURCE_URI } },
    },
    async ({ source, text, detail }) => {
      try {
        const r = source === "eric" ? await ericLookup(text)
          : source === "trials" ? await ctLookup(text)
          : source === "pmc" ? await pmcLookup(text)
          : await pubmedLookup(text);
        return textResult(withPmcNotes(source, withDetail(withFlags(await withCitations(r)), detail)));
      } catch (e) { return errorResult(e); }
    },
  );

  // ── Snowballing — the records the seeds cite and the records citing them ──
  registerAppTool(
    server,
    "reviewseed_snowball",
    {
      title: "Snowball from PubMed or PubMed Central records",
      description:
        "Citation searching (snowballing) from PubMed or PubMed Central records you already trust: finds the PubMed records they cite (backward) and the " +
        "PubMed records that cite them (forward), and returns the best-connected first, ranked by how many of the seeds each is linked to. " +
        "The results are ordinary ReviewSeed records with MeSH headings and keywords, so they can be harvested like any other; retracted " +
        "ones are flagged. `snowball.links` says, for each record by PMID, how it is linked (\"cited by seeds 1 and 4; cites seed 2\") and `citations`, its citation count in OpenAlex (other indexes count differently, so name the source when quoting it); seed " +
        "numbers follow the order of `pmids`. `snowball.methods` is a paragraph for a review's methods section: pass it on when the user is " +
        "writing up a search, with `snowball.reference`, the reference OpenAlex asks to be cited. `snowball.seedsNotFound` lists seeds with no citation data. `snowball.notes` holds what the user should be " +
        "told: a seed whose citing records were not all read, and records dated after a seed listed as citing them (later versions of the " +
        "work cited, such as an updated Cochrane review; each carries a `note` in `snowball.links`). `snowball.citedNotInPubmed` counts works " +
        "in the seeds' reference lists that have no PubMed record and so were never candidates; `snowball.notReturnedByPubmed` counts ranked " +
        "candidates PubMed returned no record for. Citation links come from OpenAlex, which is a day or so behind PubMed; only works with a " +
        "PubMed record are taken, so books, theses, preprints and journals PubMed does not index are left out. " +
        "ERIC and ClinicalTrials.gov records cannot be snowballed. Pass a PubMed Central record by its PMCID (it need not have a PMID); the methods " +
        "paragraph then names the seeds as PubMed Central records. The results are PubMed records either way. Renders as an interactive result picker when the UI is available.",
      inputSchema: z.object({
        pmids: z.array(z.string()).min(1).max(SNOWBALL_MAX_SEEDS).describe(`The seed records, as PMIDs, or PMCIDs (PMC and digits) for PubMed Central records (up to ${SNOWBALL_MAX_SEEDS})`),
        direction: z.enum(["both", "backward", "forward"]).default("both").describe("backward: what the seeds cite. forward: what cites the seeds."),
        citationsPerSeed: z.number().int().min(1).max(SNOWBALL_MAX_CITATIONS).default(SNOWBALL_DEFAULT_CITATIONS).describe(`The most citing records to read for one seed (default ${SNOWBALL_DEFAULT_CITATIONS}, the most allowed). A heavily cited seed has thousands; the rest are left out and the result says so. Each 200 read is one OpenAlex request.`),
        citingOrder: z.enum(["most_cited", "newest"]).default("most_cited").describe("Which citing records to take when a seed has more than citationsPerSeed"),
        minSeeds: z.number().int().min(1).max(SNOWBALL_MAX_SEEDS).default(1).describe("Keep only records linked to at least this many seeds. 2 or more cuts the list to records several seeds agree on."),
        limit: z.number().int().min(1).max(SNOWBALL_MAX_SHOWN).default(20).describe("How many of the best-ranked records to return"),
        detail: detailSchema,
      }),
      annotations: READS_REMOTE,
      _meta: { ui: { resourceUri: RESOURCE_URI } },
    },
    async ({ pmids, direction, citationsPerSeed, citingOrder, minSeeds, limit, detail }) => {
      try {
        const r = await runSnowball(pmids, { direction, citationsPerSeed, citingOrder, minSeeds, limit });
        return textResult("error" in r ? r : withDetail(withFlags(r), detail));
      } catch (e) { return errorResult(e); }
    },
  );

  // ── Advanced search — same shared-resourceUri pattern as search/lookup ────
  registerAppTool(
    server,
    "reviewseed_advanced_search",
    {
      title: "Advanced search ReviewSeed",
      description: "List the field-specific search options for a source, or assemble+run a field-specific query built from multiple rows " +
        "combined with AND/OR/NOT (mirrors each database's own advanced-search builder). Renders as an interactive result picker when the UI is available.",
      inputSchema: z.object({
        source: sourceEnum,
        rows: z.array(z.object({
          field: z.string().describe("Field tag — call with an empty rows array first to see valid tags for this source"),
          value: z.string().describe(
            "Trailing-* truncation works on PubMed/PubMed Central/ERIC but not ClinicalTrials.gov (Essie treats \"*\" literally, " +
            "not as a wildcard) — see reviewseed_search's query description for the verified counts.",
          ),
          op: z.enum(["AND", "OR", "NOT"]).optional().describe("Operator joining this row to the previous one; ignored on the first row"),
        })).default([]),
        run: z.boolean().default(true).describe("Also execute the assembled query against the source"),
        page: z.number().int().min(1).max(5).default(1),
        detail: detailSchema,
      }),
      annotations: READS_REMOTE,
      _meta: { ui: { resourceUri: RESOURCE_URI } },
    },
    async ({ source, rows, run, page, detail }) => {
      try {
        if (!rows.length) {
          const fields = source === "eric" ? ERIC_ADV_FIELDS : source === "trials" ? CT_ADV_FIELDS : source === "pmc" ? PMC_FIELDS : PUBMED_FIELDS;
          return textResult(withPmcNotes(source, { fields, message: `Pass rows:[{field,value}] using one of these field tags for ${SOURCE_LABEL[source]}.` }));
        }
        const assemble = source === "eric" ? ericAssembleTerm : source === "trials" ? ctAssembleTerm : source === "pmc" ? pmcAssembleTerm : pubmedAssembleTerm;
        const query = rows.map((r, i) => {
          const snippet = assemble(r.field, r.value);
          return i === 0 ? snippet : `${r.op ?? "AND"} ${snippet}`;
        }).join(" ");
        if (!run) return textResult(withPmcNotes(source, { query }, query));
        const results = await runSearch(source, query, page, 10);
        return textResult(withPmcNotes(source, withDetail(withFlags(await withCitations({ query, ...results })), detail), query));
      } catch (e) { return errorResult(e); }
    },
  );

  // ── Vocabulary explorer ────────────────────────────────────────────────────
  server.registerTool(
    "reviewseed_vocab_search",
    {
      description:
        "Search the MeSH or ERIC Thesaurus controlled vocabulary by heading OR synonym (e.g. \"heart attack\" finds " +
        "Myocardial Infarction). Rows include `via` — the synonym/entry-term that matched, i.e. the print-thesaurus " +
        "cross-reference — when the match wasn't on the canonical label itself.",
      inputSchema: z.object({
        vocab: z.enum(["mesh", "eric"]),
        query: z.string(),
      }),
      annotations: READS_REMOTE,
    },
    async ({ vocab, query }) => {
      try {
        if (vocab === "mesh") {
          // A slow NLM lookup is upstream, not a ReviewSeed fault — say so in the
          // result so the answer explains the wait instead of just being late.
          const started = Date.now();
          const rows = await meshVocabSearch(query);
          const slow = isSlowLookup(started, Date.now());
          return textResult(slow ? { rows, slow, notice: SLOW_LOOKUP_NOTICE } : { rows });
        }
        const rows = await ericThesaurusSearch(query);
        return rows === undefined
          ? textResult({ rows: [], error: `Couldn't load the ERIC Thesaurus ${ERIC_THESAURUS_EDITION} snapshot` })
          : textResult({ rows });
      } catch (e) { return errorResult(e); }
    },
  );

  server.registerTool(
    "reviewseed_vocab_details",
    {
      description:
        "Get the scope note (MeSH only), entry terms / Use-For synonyms, and broader/narrower headings for a MeSH or " +
        "ERIC Thesaurus term. Broader/narrower terms can be passed back into reviewseed_vocab_search to walk the hierarchy. " +
        "An empty `scopeNote` always comes with a `scopeNoteStatus` saying why — never read it as \"this heading has no definition\".",
      inputSchema: z.object({
        vocab: z.enum(["mesh", "eric"]),
        label: z.string().describe("The canonical heading/descriptor label (not a synonym)"),
        id: z.string().optional().describe("MeSH descriptor id, if known from a prior vocab_search result. Optional: without it the id is looked up from the label (one extra request)."),
      }),
      annotations: READS_REMOTE,
    },
    async ({ vocab, label, id }) => {
      try {
        if (vocab === "mesh") {
          const started = Date.now();
          // The scope note is keyed by descriptor id. Without one, resolve it
          // from the label instead of returning a blank note that reads as
          // "no definition".
          const resolvedId = id ?? await meshDescriptorId(label);
          const details = await meshVocabDetails(label, resolvedId ?? undefined);
          const status = details.scopeNote ? {} : {
            scopeNoteStatus: resolvedId
              ? "NLM returned no scope note for this descriptor. Some headings have none, and the lookup can also fail silently — check the MeSH Browser before concluding it is undefined."
              : `No MeSH heading is named exactly "${label}", so there is no scope note to return. Use reviewseed_vocab_search to find the canonical label.`,
          };
          const out = { ...(resolvedId ? { id: resolvedId } : {}), ...details, ...status };
          const slow = isSlowLookup(started, Date.now());
          return textResult(slow ? { ...out, slow, notice: SLOW_LOOKUP_NOTICE } : out);
        }
        const details = await ericThesaurusDetails(label);
        return details === undefined
          ? textResult({ terms: [], bt: [], nt: [], scopeNote: "", error: `Couldn't load the ERIC Thesaurus ${ERIC_THESAURUS_EDITION} snapshot` })
          : textResult(details);
      } catch (e) { return errorResult(e); }
    },
  );

  // ── Author lookup ──────────────────────────────────────────────────────────
  server.registerTool(
    "reviewseed_author_search",
    {
      description:
        "Find everything a given author has published in the chosen source.",
      inputSchema: z.object({
        source: sourceEnum,
        name: z.string(),
        page: z.number().int().min(1).max(5).default(1),
        detail: detailSchema,
      }),
      annotations: READS_REMOTE,
    },
    async ({ source, name, page, detail }) => {
      try {
        const r = source === "eric" ? await ericAuthorSearch(name, page, 10)
          : source === "trials" ? await ctAuthorSearch(name)
          : source === "pmc" ? await pmcAuthorSearch(name, page, 10)
          : await pubmedAuthorSearch(name, page, 10);
        return textResult(withPmcNotes(source, withDetail(withFlags(await withCitations(r)), detail)));
      } catch (e) { return errorResult(e); }
    },
  );

  // ── Compare query variants ─────────────────────────────────────────────────
  server.registerTool(
    "reviewseed_compare_queries",
    {
      description:
        "Run 2-6 query variants against the same source in one call — for tuning a tight-vs-broad search string, or " +
        "checking whether adding a term meaningfully changes a result set. Returns each variant's real total count " +
        "(from the source's own count, not sampled) plus which ids in a top-ranked sample are unique to that variant. " +
        "The uniqueness comparison is a SAMPLE of top matches, not a full-corpus diff — two variants with identical " +
        "totals can still sample as 100% unique to each other if they're retrieving different (equally-sized) result " +
        "sets. ClinicalTrials.gov always samples exactly 10 per variant (its API's fixed page size); PubMed/PubMed Central/ERIC honor " +
        "sampleSize up to 50. All variants run against ONE source: this does not compare a PubMed query with a PubMed Central one. " +
        "For PubMed Central the ladder has a full-text rung in place of the all-fields one.",
      inputSchema: z.object({
        source: sourceEnum,
        queries: z.array(z.object({
          label: z.string().describe('Short name for this variant, e.g. "tight" or "broad"'),
          query: z.string(),
        })).max(6).default([])
          .describe("Hand-written variants. Omit and pass `autoFrom` to have the tuning ladder generated instead."),
        autoFrom: z.object({
          pool: poolSchema,
          kwFields: kwFieldsSchema,
          booleanOpts: z.object({
            kwOp: z.enum(["OR", "AND"]).default("OR"),
            vocabOp: z.enum(["OR", "AND"]).default("OR"),
            joinOp: z.enum(["AND", "OR"]).default("OR"),
          }).prefault({}),
          framework: frameworkSpecSchema.optional().describe(FRAMEWORK_HINT),
        }).optional()
          .describe("Generate the standard tuning ladder from a term pool: as-built, headings-only, free-text-only, " +
                    "broadened to all fields, narrowed to titles, and keywords AND'd. Rungs that cannot differ from " +
                    "the baseline are reported under `skipped` with a reason rather than dropped. With `framework`, " +
                    "each rung keeps the concept structure; a rung that empties a concept says so in its `rationale`."),
        sampleSize: z.number().int().min(5).max(50).default(20).describe("Top-ranked ids per variant to sample for uniqueness"),
      }),
      annotations: READS_REMOTE,
    },
    async ({ source, queries, autoFrom, sampleSize }) => {
      let skipped: Array<{ key: string; label: string; reason: string }> = [];
      // Framework rungs that lost a whole concept: the caution travels with the count.
      const rungNotes: Record<string, string> = {};
      if (autoFrom) {
        const v = buildQueryVariants(autoFrom.pool, autoFrom.kwFields, autoFrom.booleanOpts, source, autoFrom.framework);
        skipped = v.skipped;
        // Cap at the tool's own limit, and say so rather than truncating quietly.
        queries = v.variants.slice(0, 6).map(x => ({ label: x.label, query: x.query }));
        for (const x of v.variants.slice(0, 6)) if (x.droppedConcepts?.length) rungNotes[x.label] = x.rationale;
        if (v.variants.length > 6) {
          skipped = [...skipped, { key: "over-limit", label: "Beyond six variants",
            reason: `${v.variants.length - 6} further rung(s) were not run: this tool compares at most six at once.` }];
        }
      }
      if (queries.length < 2) {
        return errorResult(new Error("Need at least two variants to compare. Pass `queries` with two or more, or `autoFrom` with a pool that yields more than one rung."));
      }
      // Sequential, not concurrent: firing 2-6 esearch+efetch pipelines at
      // once against NCBI (whose unauthenticated cap is a tight 3 req/sec)
      // measurably increases 429s beyond what a solo reviewseed_search call
      // sees, since overlapping in-flight requests aren't fully avoided by
      // request-start pacing alone — confirmed live: a concurrent pair failed
      // where the same two queries run one after another mostly didn't. Each
      // variant still gets its own try/catch so one transient failure can't
      // blank out the others.
      const results: Array<{ label: string; query: string; total: number | null; error?: string; ids: string[] }> = [];
      for (const q of queries) {
        try {
          const r = await runSearch(source, q.query, 1, sampleSize);
          results.push({ label: q.label, query: q.query, total: r.error ? null : r.total, error: r.error, ids: r.articles.map(a => a.pmid) });
        } catch (e) {
          results.push({ label: q.label, query: q.query, total: null, error: e instanceof Error ? e.message : String(e), ids: [] });
        }
      }
      const idSets = results.map(r => new Set(r.ids));
      const comparison = results.map((r, i) => ({
        label: r.label,
        query: r.query,
        total: r.total,
        error: r.error,
        sampled: r.ids.length,
        uniqueToThisVariant: r.ids.filter(id => !idSets.some((s, j) => j !== i && s.has(id))),
        ...(rungNotes[r.label] ? { caution: rungNotes[r.label] } : {}),
      }));
      return textResult(withPmcNotes(source, skipped.length ? { comparison, skipped } : { comparison }));
    },
  );

  // ── Query assembly — the one tool useful even with the UI never opened ────
  server.registerTool(
    "reviewseed_assemble_query",
    {
      description:
        "Assemble a Boolean or framework-structured (PICO, PECO, SPIDER, PCC, ...) search string from a curated term " +
        "pool, in the target source's own syntax (PubMed and PubMed Central bracket tags, ERIC field prefixes, or ClinicalTrials.gov " +
        "AREA[...] operators). For PubMed Central, set a keyword's field to `body` in `kwFields` to search it in full text; the default stays title/abstract. Boolean mode treats the whole pool as ONE concept: keywords, headings and " +
        "snippets are OR'd together by default, because a record matching either the free text or the heading belongs " +
        "in the set. For a question with several concepts (population, intervention, ...) use mode \"framework\", " +
        "which ORs within each bucket and ANDs the buckets. Call with mode \"framework\" and no `framework.key` to list the ten available frameworks. " +
        "Callable directly without ever opening the UI.",
      inputSchema: z.object({
        source: sourceEnum,
        pool: poolSchema,
        kwFields: kwFieldsSchema.describe(
          `Per-keyword field tag; defaults to tiab. Same 5 tags for every source — ${KW_FIELD_TAGS} — ` +
          "each source re-translates them into its own native syntax (PubMed and PubMed Central bracket tags, ERIC field prefixes, or ClinicalTrials.gov AREA[...] operators). Not ERIC's or Trials' own field names.",
        ),
        mode: z.enum(["boolean", "framework"]).default("boolean"),
        booleanOpts: z.object({
          kwOp: z.enum(["OR", "AND"]).default("OR"),
          vocabOp: z.enum(["OR", "AND"]).default("OR"),
          joinOp: z.enum(["AND", "OR"]).default("OR"),
        }).prefault({}),
        framework: z.object({
          key: z.string().describe("One of the FRAMEWORKS keys, e.g. PICO, PECO, SPIDER, PCC, Custom"),
          buckets: z.record(z.string(), z.array(z.string())).describe("Bucket key -> term labels placed in that bucket"),
        }).optional(),
      }),
      annotations: READS_LOCAL,
    },
    async ({ source, pool, kwFields, mode, booleanOpts, framework }) => {
      try {
        if (mode === "framework" && !framework?.key) {
          return textResult({
            frameworks: Object.fromEntries(Object.entries(FRAMEWORKS).map(([k, f]) => [k, { full: f.full, tag: f.tag, blurb: f.blurb, buckets: f.buckets }])),
          });
        }
        const query = mode === "framework"
          ? buildFrameworkQuery(framework!.key, framework!.buckets, pool, kwFields, source)
          : buildBooleanQuery(pool, kwFields, booleanOpts, source);
        return textResult(withPmcNotes(source, { query }, query));
      } catch (e) { return errorResult(e); }
    },
  );

  // ── MeSH ↔ ERIC crosswalk ──────────────────────────────────────────────────
  server.registerTool(
    "reviewseed_crosswalk",
    {
      description:
        "Suggest ERIC Thesaurus descriptors that might correspond to MeSH headings, for a question that spans health and " +
        "education. Offline, from the shipped ERIC Thesaurus snapshot. CRITICAL: no official MeSH–ERIC mapping exists, so " +
        "these are CANDIDATES with evidence, not a mapping — report them as such and never substitute one for the other " +
        "without the user confirming. Confidence is tiered and the tiers matter: `strong` means both vocabularies use the " +
        "same label; `likely` and `possible` rest on synonyms or on the head noun of an inverted MeSH heading. A synonym " +
        "match is the least trustworthy, because ERIC sometimes folds a term into a broader descriptor — MeSH " +
        "`Mindfulness` matches ERIC `Metacognition` that way, and `Asthma` matches `Diseases`, both of which would be " +
        "poor searches. Finding nothing is a real answer: the vocabularies cover different literatures.",
      inputSchema: z.object({
        headings: z.array(z.object({
          label: z.string().describe("The MeSH heading"),
          entryTerms: z.array(z.string()).default([])
            .describe("Its NLM entry terms, if known — they widen the search for a counterpart"),
        })).min(1).max(30),
      }),
      annotations: READS_LOCAL,
    },
    async ({ headings }) => {
      try {
        const thesaurus = await ericThesaurusAll();
        if (!thesaurus) {
          return errorResult(new Error(`Couldn't load the ERIC Thesaurus ${ERIC_THESAURUS_EDITION} snapshot, so no crosswalk is possible.`));
        }
        const results = headings.map(h => crosswalkCandidates(h.label, h.entryTerms, thesaurus));
        return textResult({ ...buildCrosswalkReport(results), thesaurusEdition: ERIC_THESAURUS_EDITION });
      } catch (e) { return errorResult(e); }
    },
  );

  // ── Terminology drift ──────────────────────────────────────────────────────
  server.registerTool(
    "reviewseed_terminology_drift",
    {
      description:
        "Check whether MeSH headings can actually reach the years a search claims to cover. A heading only retrieves " +
        "records indexed AFTER NLM created it: search Mindfulness[MeSH] and nothing before 2014 comes back, because " +
        "indexers had no such heading — a silent hole in any review claiming complete coverage. For each heading this " +
        "reports the introduction year, NLM's own history note, and the earlier heading NLM says to use instead where one " +
        "exists. Pass `coverageFrom` (the first year your search covers); omit it and the search is treated as reaching " +
        "back indefinitely, which makes gaps MORE relevant, not less. A gap is a gap in the INDEXING, not in the " +
        "literature — free-text terms close it. Headings from 1966 or earlier are exempt: that's when MEDLINE began.",
      inputSchema: z.object({
        headings: z.array(z.object({
          label: z.string(),
          id: z.string().optional().describe("MeSH descriptor id if known, e.g. D064866 — saves a lookup"),
        })).min(1).max(25),
        coverageFrom: z.number().int().min(1800).max(2200).nullable().default(null)
          .describe("First year the search covers; null means no date limit"),
      }),
      annotations: READS_REMOTE,
    },
    async ({ headings, coverageFrom }) => {
      try {
        const inputs = [];
        const nlm = new Questions();
        // Sequential: NLM's SPARQL endpoint is the service that degraded on
        // 2026-07-29, and a burst is what a report should never send it.
        for (const h of headings) {
          const hist = await nlm.ask([h.label], async () => {
            let id = h.id;
            if (!id) {
              const rows = await meshVocabSearch(h.label);
              id = rows.find(r => r.label.toLowerCase() === h.label.toLowerCase())?.id ?? rows[0]?.id;
            }
            return id ? meshHistory(id) : { dateIntroduced: null, historyNote: null };
          });
          inputs.push({ label: h.label, ...(hist ?? { lookupFailed: true }) });
        }
        return textResult({
          ...buildDriftReport(inputs, coverageFrom),
          ...(nlm.failure ? { lookupError: nlm.failure } : {}),
        });
      } catch (e) { return errorResult(e); }
    },
  );

  // ── Screening handoff ──────────────────────────────────────────────────────
  server.registerTool(
    "reviewseed_export_records",
    {
      description:
        "Turn records into a file a screening tool will accept: RIS (Covidence, Rayyan, Zotero, EndNote), BibTeX, or " +
        "CSV. Deduplicates within the set by DOI then accession, and reports which ids it dropped so the count can be " +
        "audited. Also returns PRISMA flow starting numbers when you pass `searchLog` — records identified per database, " +
        "exported, duplicates removed — together with the numbers ReviewSeed CANNOT know (screened, excluded, included, " +
        "hand-searched), which must not be presented as a complete flow diagram. Note the format details are load-bearing: " +
        "RIS uses CRLF and two spaces before each tag's dash, because importers reject anything else. Return the `content` " +
        "verbatim for the user to save; don't reformat it.",
      inputSchema: z.object({
        format: z.enum(["ris", "bibtex", "csv"]).default("ris"),
        records: z.array(z.record(z.string(), z.unknown())).min(1)
          .describe("Article objects as returned by reviewseed_search / _lookup with detail \"full\"; brief ones have lost most of their authors"),
        source: sourceEnum.optional().describe("Fallback database for records that don't carry `src`"),
        searchLog: z.array(z.object({ at: z.string(), source: z.string(), query: z.string(), total: z.number() }))
          .default([]).describe("The protocol's search log, to compute PRISMA identified counts"),
        dedupe: z.boolean().default(true),
      }),
      annotations: READS_LOCAL,
    },
    async ({ format, records, source, searchLog, dedupe }) => {
      try {
        // The same builder the panel's export bar uses, so the two cannot drift
        const file = buildExportFile(format, records as never[], source, dedupe);
        return textResult({ ...file, prisma: prismaCounts(searchLog, file.exported, file.duplicatesRemoved) });
      } catch (e) { return errorResult(e); }
    },
  );

  // ── Search protocol + term yield ───────────────────────────────────────────
  // The seam the other report tools read: receipt takes the protocol this
  // returns. Query string comes from the same builders as assemble_query, so
  // the two tools can't disagree about what was searched.
  server.registerTool(
    "reviewseed_protocol",
    {
      description:
        "Build the search protocol for a strategy — the citable, PRISMA-S-shaped record of database and platform, query " +
        "as sent, every pooled term with how it got there, limits, vocabulary editions and the searches run — plus a term " +
        "yield report: which terms the seed records actually support, which rest on a single record, and the keyword vs " +
        "controlled-vocabulary balance. Pass the result's `protocol` to reviewseed_receipt to fingerprint the strategy. " +
        "Provenance is the point: record in `termSources` the ids of the records each term was harvested from (e.g. the " +
        "PMIDs whose MeSH headings you pooled) and its origin. NEVER invent provenance — a term with no recorded source " +
        "is honestly reported as uncorroborated, which is a finding, not an error. Likewise only put searches you " +
        "actually ran, with their real totals, in `searchLog`.",
      inputSchema: z.object({
        source: sourceEnum,
        pool: poolSchema,
        kwFields: kwFieldsSchema.describe(`Per-keyword field tag; defaults to tiab. ${KW_FIELD_TAGS}`),
        mode: z.enum(["boolean", "framework"]).default("boolean"),
        booleanOpts: z.object({
          kwOp: z.enum(["OR", "AND"]).default("OR"),
          vocabOp: z.enum(["OR", "AND"]).default("OR"),
          joinOp: z.enum(["AND", "OR"]).default("OR"),
        }).prefault({}),
        framework: z.object({
          key: z.string().describe("One of the FRAMEWORKS keys, e.g. PICO, PECO, SPIDER, PCC, Custom"),
          buckets: z.record(z.string(), z.array(z.string())).describe("Bucket key -> term labels placed in that bucket"),
        }).optional(),
        selected: z.record(z.string(), z.array(z.string())).optional()
          .describe("Pool key -> the terms actually used in the query. Omit to mean everything pooled is used"),
        filters: z.array(z.string()).default([])
          .describe("Human-readable limits applied, e.g. \"Publication date: 2015-2025\" — PRISMA-S asks you to cite them"),
        searchLog: z.array(z.object({ at: z.string(), source: sourceEnum, query: z.string(), total: z.number() }))
          .default([]).describe("Searches actually run, with ISO timestamps and the totals they returned"),
        termSources: z.record(z.string(), z.record(z.string(), z.object({
          ids: z.array(z.string()).default([]),
          from: z.enum(["seed", "vocab", "synonym", "advanced", "facet", "hedge", "manual"]),
        }))).default({}).describe(
          "Pool key -> term -> { ids, from }. `ids` are the record ids (PMID / PMCID / ERIC accession / NCT id) the term came " +
          "from; `from` is how it entered the pool: seed (harvested from a record), vocab (vocabulary explorer), synonym " +
          "(entry term / Use-For), advanced, hedge (published filter), manual (typed by the searcher).",
        ),
      }),
      annotations: READS_LOCAL,
    },
    async ({ source, pool, kwFields, mode, booleanOpts, framework, selected, filters, searchLog, termSources }) => {
      try {
        if (mode === "framework" && !framework?.key) {
          return errorResult(new Error("mode \"framework\" needs `framework.key` and `buckets`. Call reviewseed_assemble_query in framework mode with no key to list the ten frameworks."));
        }
        const query = mode === "framework"
          ? buildFrameworkQuery(framework!.key, framework!.buckets, pool, kwFields, source)
          : buildBooleanQuery(pool, kwFields, booleanOpts, source);
        const protocol = buildSearchProtocol({
          generatedAt: new Date().toISOString(),
          tool: { name: "ReviewSeed", version: SERVER_VERSION, surface: "mcp-app" },
          source, pool, kwFields, mode, query, selected, booleanOpts,
          framework: mode === "framework" ? framework! : null,
          filters: { summary: filters },
          searchLog,
          termSources: termSources as TermSources,
        });
        return textResult({ protocol, termYield: buildTermYield(protocol) });
      } catch (e) { return errorResult(e); }
    },
  );

  // ── Reproducibility receipt / re-run diff ──────────────────────────────────
  server.registerTool(
    "reviewseed_receipt",
    {
      description:
        "Make a reproducibility receipt for a search strategy, or diff a saved receipt against a fresh one to see what " +
        "changed in the literature since. A receipt fingerprints the REPRODUCIBLE parts — database, query as sent, limits, " +
        "vocabulary editions — and records the total and a sample of ids at that moment; that fingerprint is what a review " +
        "update cites. The fingerprint is a change DETECTOR, not a signature: it proves two runs describe the same search, " +
        "not that nobody edited the receipt. When diffing, respect `comparable`: if it is false the strategy itself " +
        "changed, and the count difference says nothing about the literature — never report it as 'N new records since'. " +
        "Id movement is reported only within the sampled sets, which are not the full result set.",
      inputSchema: z.object({
        protocol: z.record(z.string(), z.unknown()).optional()
          .describe("A reviewseed.search-protocol/1 object to build a receipt from"),
        run: z.object({
          searchedAt: z.string().nullable().optional(),
          total: z.number().nullable().optional(),
          sampledIds: z.array(z.string()).optional(),
        }).optional().describe("Observed results to stamp onto the receipt; defaults to the protocol's own search log"),
        diff: z.object({
          before: z.record(z.string(), z.unknown()),
          after: z.record(z.string(), z.unknown()),
        }).optional().describe("Two reviewseed.receipt/1 objects to compare"),
      }),
      annotations: READS_LOCAL,
    },
    async ({ protocol, run, diff }) => {
      try {
        if (diff) return textResult(diffReceipts(diff.before as never, diff.after as never));
        if (!protocol) return errorResult(new Error("Pass either `protocol` to build a receipt, or `diff` with two receipts to compare."));
        return textResult(buildReceipt(protocol as never, run ?? {}));
      } catch (e) { return errorResult(e); }
    },
  );

  // ── Methodological filters (hedges) ────────────────────────────────────────
  server.registerTool(
    "reviewseed_hedges",
    {
      description:
        "List published methodological search filters — 'hedges' — for a source, or attach one to a query. Covers the " +
        "Cochrane randomised-trial filter in both published versions (sensitivity-maximising for a full systematic " +
        "review; sensitivity- and precision-maximising for a smaller set), NLM's systematic-review publication type, human/animal " +
        "scoping, ERIC peer-review and education-level limits, and ClinicalTrials.gov study type. None is offered for PubMed Central: " +
        "the PubMed filters rest on publication-type tags it does not have, and none has been validated there. EVERY entry carries its " +
        "publisher, a citation, its sensitivity/precision trade-off, and a `validated` flag that is FALSE for convenience " +
        "clusters nobody has measured — pass that flag on to the user rather than presenting all filters as equivalent. " +
        "These strings are point-in-time transcriptions (verified dates are in `caveat`); always surface `caveat` telling the user to " +
        "check the citation against the current published version before relying on it in a review. Pass `apply` with a " +
        "query to get the combined string back, correctly parenthesised.",
      inputSchema: z.object({
        source: sourceEnum.optional().describe("Restrict to one source's filters; omit for the whole catalogue"),
        apply: z.object({
          hedgeId: z.string(),
          query: z.string(),
        }).optional().describe("Attach a filter to a query and return the combined string"),
      }),
      annotations: READS_LOCAL,
    },
    async ({ source, apply }) => {
      try {
        if (apply) {
          const h = getHedge(apply.hedgeId);
          if (!h) return errorResult(new Error(`Unknown filter "${apply.hedgeId}". Call without \`apply\` to list the catalogue.`));
          if (source === "pmc") return errorResult(new Error(`"${h.id}" is a ${SOURCE_LABEL[h.source]} filter and is not applied to a PubMed Central query: PubMed Central lacks the tags these filters use.`));
          return textResult({
            hedge: h,
            query: applyHedge(apply.query, h),
            caveat: HEDGE_CAVEAT,
            ...(h.validated ? {} : { warning: "This filter is NOT validated — no published performance data. Say so when you report it." }),
          });
        }
        if (source === "pmc") {
          return textResult({
            caveat: HEDGE_CAVEAT, hedges: [],
            note: "No published filter is offered for PubMed Central. The PubMed filters rest on publication-type and subset tags " +
              "that PubMed Central does not have (it reads them as All Fields), and none has been validated against it. " +
              "Apply study-design limits in PubMed, or at screening.",
          });
        }
        return textResult({ caveat: HEDGE_CAVEAT, hedges: source ? hedgesFor(source) : HEDGES });
      } catch (e) { return errorResult(e); }
    },
  );

  // ── Search lint / PRESS self-audit ─────────────────────────────────────────
  server.registerTool(
    "reviewseed_lint_query",
    {
      description:
        "Mechanically audit a search string before it goes to peer review, and map every finding onto the six PRESS " +
        "domains (translation, operators, subject headings, text words, syntax, limits). Catches things that break or " +
        "silently mis-run a search — unbalanced parentheses or quotes, a dangling operator, truncation inside a quoted " +
        "phrase, a field tag that does nothing on the chosen source — plus judgement notes like headings-without-keywords. " +
        "For PubMed Central it also names PubMed tags that PubMed Central reads as All Fields ([pt], [ab], [ot] and others), [tw], which means full text there, " +
        "and terms with no field tag, which are searched in reference lists too. " +
        "Offline and deterministic. It also returns `notChecked`: what it deliberately does NOT assess, including whether " +
        "a heading is already covered by exploding a broader one (needs the hierarchy) and whether a limit is justified " +
        "(needs you). Severity means something: `error` = cannot run as written, `warning` = will run but not as intended, " +
        "`info` = a defensible choice worth stating. Report the findings AND the notChecked list; a clean lint is not a " +
        "peer review.",
      inputSchema: z.object({
        source: sourceEnum,
        query: z.string().describe("The assembled search string to audit"),
        pool: poolSchema.optional().describe("Pass the term pool for the term-level checks (hyphens, short terms, field tags)"),
        kwFields: kwFieldsSchema,
        filterSummary: z.array(z.string()).default([])
          .describe("Limits already applied, in prose — PRESS asks for each to be justified"),
      }),
      annotations: READS_LOCAL,
    },
    async ({ source, query, pool, kwFields, filterSummary }) => {
      try {
        return textResult(lintQuery({ source, query, pool, kwFields, filterSummary }));
      } catch (e) { return errorResult(e); }
    },
  );

  // ── Evidence gap map ───────────────────────────────────────────────────────
  server.registerTool(
    "reviewseed_evidence_map",
    {
      description:
        "Concept × concept intersection counts — the grid a scoping or mapping review uses to find where the " +
        "literature is THIN. For every pair of concepts it reports how many records match both, so the interesting " +
        "cells are the zeros, not the big numbers. Only the upper triangle is queried (the intersection is " +
        "symmetric), and counts are cached within the process, so re-running after one edit is nearly free. Costs " +
        "one count query per unique pair: n concepts means n(n+1)/2 queries, so it caps at 8 concepts and NAMES what " +
        "it dropped rather than truncating silently. A zero can be a real gap or a vocabulary mismatch — say which " +
        "you checked before calling it a gap.",
      inputSchema: z.object({
        source: sourceEnum,
        concepts: z.array(z.object({
          label: z.string(),
          kind: z.enum(["keyword", "vocab"]).describe("`vocab` for a MeSH heading / ERIC descriptor, `keyword` for free text"),
        })).min(2).max(8),
        kwFields: kwFieldsSchema,
      }),
      annotations: READS_REMOTE,
    },
    async ({ source, concepts, kwFields }) => {
      try {
        const cells: Record<string, number | null> = {};
        const zeros: string[] = [];
        let searches = 0, failed = 0, failure = "";
        // Sequential: concurrent bursts against NCBI measurably increase 429s.
        for (let i = 0; i < concepts.length; i++) {
          for (let j = i; j < concepts.length; j++) {
            const q = matrixCellQuery(source, concepts[i], concepts[j], kwFields);
            try {
              const r = await runSearch(source, q, 1, 1);
              if (r.error) throw new Error(r.error);
              cells[`${i}:${j}`] = r.total;
              cells[`${j}:${i}`] = r.total;
              searches++;
              if (i !== j && r.total === 0) zeros.push(`${concepts[i].label} × ${concepts[j].label}`);
            } catch (e) {
              cells[`${i}:${j}`] = null; cells[`${j}:${i}`] = null; failed++;
              failure ||= e instanceof Error ? e.message : String(e);
            }
          }
        }
        const values = Object.values(cells).filter((v): v is number => typeof v === "number");
        return textResult(withPmcNotes(source, {
          concepts, cells, zeros,
          max: values.length ? Math.max(...values) : 0,
          searchesRun: searches,
          failed,
          note: "Cells count records matching BOTH concepts. Read the zeros: each is either a genuine gap in " +
                "the literature or a vocabulary mismatch. Only the upper triangle was queried; the grid is symmetric." +
                (failed ? ` ${failed} of ${searches + failed} searches failed (${failure}); their cells are null, which is not a zero. Run the map again to fill them.` : ""),
        }));
      } catch (e) { return errorResult(e); }
    },
  );

  // ── Recall validation against a known-item (seed) set ──────────────────────
  server.registerTool(
    "reviewseed_validate_recall",
    {
      description:
        "Relative-recall check: does a search string actually retrieve the records it was built from? Give it the " +
        "query and the seed record ids (PMIDs, ERIC accessions, or NCT ids; for PubMed Central, PMCIDs or PMIDs) and it reports which seeds the query " +
        "finds and which it MISSES — the standard known-item test for a systematic-review search. Optionally pass " +
        "`pool` and `kwFields` to also get leave-one-out term criticality: each term is dropped in turn and the " +
        "check re-run, showing which terms are load-bearing for recall and which can be pruned without losing a " +
        "single seed. For a multi-concept query also pass `framework`, so each variant keeps its concept structure. Costs one search per variant, run sequentially against the source's rate limit, so keep the " +
        "term list to what you actually want tested.",
      inputSchema: z.object({
        source: sourceEnum,
        query: z.string().describe("The assembled search string to test"),
        seedIds: z.array(z.string()).min(1).max(50)
          .describe("Record ids the query SHOULD retrieve — PMIDs, ERIC accessions (EJ…/ED…), or NCT ids. For PubMed Central, PMCIDs (PMC…) or PMIDs: a PMID whose article PubMed Central does not hold counts as missed"),
        pool: poolSchema.optional().describe("Pass the term pool to also run leave-one-out term criticality"),
        kwFields: kwFieldsSchema,
        framework: frameworkSpecSchema.optional()
          .describe("For leave-one-out on a multi-concept query. " + FRAMEWORK_HINT),
        leaveOneOut: z.boolean().default(false)
          .describe("Run the leave-one-out pass. Requires `pool`. One extra search per pooled term."),
      }),
      annotations: READS_REMOTE,
    },
    async ({ source, query, seedIds, pool, kwFields, framework, leaveOneOut }) => {
      try {
        // Which seeds does a given string retrieve? One search per string: AND
        // the string with a clause matching only the seed ids and read back the
        // surviving ids, rather than one search per seed.
        const retrieved = async (q: string): Promise<string[]> => {
          const restricted = restrictToIds(source, q, seedIds);
          if (!restricted) return [];
          const r = await runSearch(source, restricted, 1, seedIds.length);
          // Read as an empty result, a failed search would report every seed as missed
          if (r.error) throw new Error(r.error);
          // Likewise a short list: the seeds left off it would be reported as missed
          if (r.articles.length < Math.min(r.total, seedIds.length)) {
            throw new Error(`${SOURCE_LABEL[source]} counted ${r.total} matching seed records but sent ${r.articles.length}`);
          }
          // A PubMed Central seed may be given as a PMCID or as a PMID; a
          // record answers to both.
          const found = new Set(r.articles.flatMap(a => [a.pmid.toUpperCase(), ...(a.pubmedId ? [a.pubmedId] : [])]));
          return seedIds.filter(id => found.has(id.trim().toUpperCase()));
        };

        let hits: string[];
        try {
          hits = await retrieved(query);
        } catch (e) {
          throw new Error(`The recall check could not run, so this says nothing about the query: ${e instanceof Error ? e.message : String(e)}`);
        }
        const missed = seedIds.filter(id => !hits.includes(id));
        const base = {
          query,
          seedCount: seedIds.length,
          retrieved: hits,
          missed,
          recall: seedIds.length ? Number((hits.length / seedIds.length).toFixed(3)) : null,
          // A miss is not necessarily a bad query: the record may genuinely lack
          // the concepts, or not be indexed yet. Say so rather than implying fault.
          interpretation: missed.length === 0
            ? "Every seed record is retrieved. That's the floor, not proof of sensitivity — it says the query doesn't exclude what you already know."
            : `${missed.length} of ${seedIds.length} seed records are NOT retrieved. Inspect each: the record may lack the pooled terms, may not be indexed yet, or the query may be too narrow.`,
        };

        if (!leaveOneOut || !pool) return textResult(withPmcNotes(source, base));

        // Leave-one-out: drop each term, rebuild, re-check. Sequential —
        // concurrent bursts against NCBI measurably increase 429s.
        //
        // The variants are rebuilt from the pool (and framework), so they are
        // only comparable to a baseline rebuilt the same way. If that rebuild
        // is not the `query` that was passed in, measure losses against the
        // rebuild and say so — otherwise "seeds lost" would mix up the effect
        // of removing a term with the difference between two unrelated strings.
        // Compared ignoring line breaks and one redundant outer pair of parens.
        const flat = (q: string) => {
          const t = q.replace(/\s+/g, " ").trim();
          return isFullyWrapped(t) ? t.slice(1, -1).trim() : t;
        };
        const rebuilt = framework
          ? buildFrameworkQuery(framework.key, framework.buckets, pool, kwFields, source)
          : buildBooleanQuery(pool, kwFields, {}, source);
        const sameAsQuery = flat(rebuilt) === flat(query);
        // From here on a failed search costs its own term, not the recall
        // figure already in hand. With no baseline there is nothing to compare.
        const searches = new Questions();
        const baselineHits = sameAsQuery || !rebuilt.trim() ? hits : await searches.ask([], () => retrieved(rebuilt));
        if (!baselineHits) {
          return textResult(withPmcNotes(source, {
            ...base,
            leaveOneOutError: `The leave-one-out pass could not run: ${searches.failure}`,
          }));
        }
        const criticality = [];
        for (const v of leaveOneOutVariants(pool, kwFields, {}, source, framework)) {
          // Dropping the last term leaves no query at all. "Everything is lost"
          // is true but says nothing about the term, so report the degenerate
          // case as itself rather than dressing it up as criticality.
          if (v.empty) {
            criticality.push({
              term: v.term,
              pool: v.pool,
              seedsLostWithoutIt: [],
              critical: null,
              emptyWithoutIt: true,
              note: "Not testable by leave-one-out: it's the only term, so removing it leaves no query to run.",
            });
            continue;
          }
          // The last term of a concept: removing it removes the concept, which
          // BROADENS the query. No seed can be lost that way, and reading that
          // as "prunable" would be exactly wrong.
          if (v.soleInConcept) {
            criticality.push({
              term: v.term,
              pool: v.pool,
              seedsLostWithoutIt: [],
              critical: null,
              emptyWithoutIt: false,
              soleInConcept: v.soleInConcept,
              note: `Not testable by leave-one-out: it's the only term in ${v.soleInConcept}, so removing it removes the whole concept and broadens the search.`,
            });
            continue;
          }
          const got = await searches.ask([v.term], () => retrieved(v.query));
          if (!got) {
            criticality.push({
              term: v.term,
              pool: v.pool,
              seedsLostWithoutIt: [],
              critical: null,
              emptyWithoutIt: false,
              searchFailed: true,
              note: `Not tested: the search without it failed (${searches.failure}). Run the check again.`,
            });
            continue;
          }
          const lost = baselineHits.filter(id => !got.includes(id));
          criticality.push({
            term: v.term,
            pool: v.pool,
            seedsLostWithoutIt: lost,
            critical: lost.length > 0,
            emptyWithoutIt: false,
            note: lost.length
              ? `Removing it loses ${lost.length} seed record(s) — load-bearing for recall.`
              : "No seed is lost without it. Prunable for precision, though it may still matter for records outside the seed set.",
          });
        }
        const tested = criticality.filter(c => c.critical !== null).length;
        return textResult(withPmcNotes(source, {
          ...base,
          criticality,
          prunable: criticality.filter(c => c.critical === false).map(c => c.term),
          untestable: criticality.filter(c => c.critical === null).map(c => c.term),
          ...(sameAsQuery ? {} : {
            leaveOneOutBaseline: {
              query: rebuilt,
              retrieved: baselineHits,
              note: "The pool" + (framework ? " and framework rebuild" : " rebuilds") + " to a different string than `query`, so leave-one-out " +
                "losses are measured against this rebuilt string, not against `query`. " +
                (framework ? "" : "If the query has several concepts, pass `framework` so the rebuild keeps them. ") +
                "Hand edits to `query` are not reflected in the leave-one-out results.",
            },
          }),
          searchesRun: 1 + (sameAsQuery || !rebuilt.trim() ? 0 : 1) + tested,
        }));
      } catch (e) { return errorResult(e); }
    },
  );

  // ── What full text adds ─────────────────────────────────────────────────────
  // A comparison is kept for half an hour, so that paging through its records,
  // or the panel fetching them all for an export, does not run it again. NCBI
  // holds the result sets for a limited time of its own; when it has let one
  // go, the comparison is run afresh, once.
  const FULL_TEXT_TTL_MS = 30 * 60 * 1000;
  const fullTextCache = new Map<string, { at: number; result: FullTextComparison }>();
  const fullTextComparison = async (pubmedQuery: string, pmcQuery: string, fresh = false): Promise<FullTextComparison> => {
    const key = JSON.stringify([pubmedQuery, pmcQuery]);
    const hit = fullTextCache.get(key);
    if (!fresh && hit && Date.now() - hit.at < FULL_TEXT_TTL_MS) return hit.result;
    const result = await compareFullText(pubmedQuery, pmcQuery);
    fullTextCache.delete(key);
    fullTextCache.set(key, { at: Date.now(), result });
    // The oldest go first; a session compares a handful of searches at most
    while (fullTextCache.size > 20) fullTextCache.delete(fullTextCache.keys().next().value!);
    return result;
  };

  registerAppTool(
    server,
    "reviewseed_full_text_adds",
    {
      title: "What full text adds",
      description:
        "Run the PubMed Central version of a search beside the PubMed version and list the records only full text finds: " +
        "PubMed Central records the PubMed search does not retrieve, whether because PubMed holds the record but the terms " +
        "are only in the article body, or because PubMed does not hold it at all. Builds both strings from a term pool, the " +
        "way reviewseed_assemble_query does, with keywords searched in full text on the PubMed Central side (see " +
        "`keywordsInFullText`) and in title and abstract on the PubMed side; MeSH headings are the same in both. Records are " +
        "matched through NCBI's links between the two databases, not sampled, so the counts are exact. Returns the counts, a " +
        "one-line `summary`, `cautions` to pass on, a `methods` paragraph for the review's write-up, and the added records a " +
        "page at a time (call again with `page` for the next; the comparison is kept, so later pages cost one search). " +
        "NCBI links at most 10,000 records at a time: when both searches find more, the result says so and lists only the " +
        "PubMed Central records that are not in PubMed at all. Full-text matches include passing mentions, so expect lower " +
        "precision. Pass on `coverageNote`. Renders as the interactive record list when the UI is available, with an export " +
        "of every added record for screening.",
      inputSchema: z.object({
        pool: poolSchema,
        kwFields: kwFieldsSchema.describe(`Per-keyword field tag; defaults to tiab. ${KW_FIELD_TAGS}`),
        booleanOpts: z.object({
          kwOp: z.enum(["OR", "AND"]).default("OR"),
          vocabOp: z.enum(["OR", "AND"]).default("OR"),
          joinOp: z.enum(["AND", "OR"]).default("OR"),
        }).prefault({}),
        framework: frameworkSpecSchema.optional().describe(FRAMEWORK_HINT),
        keywordsInFullText: z.enum(["auto", "all", "as-set"]).default("auto").describe(
          "Which keywords the PubMed Central side searches in full text. \"all\": every keyword. \"as-set\": only those " +
          "whose `kwFields` entry is `body`. \"auto\" (default): \"as-set\" when any keyword is marked `body`, otherwise \"all\"."),
        page: z.number().int().min(1).max(500).default(1),
        pageSize: z.number().int().min(1).max(200).default(10),
        detail: detailSchema,
      }),
      annotations: READS_REMOTE,
      _meta: { ui: { resourceUri: RESOURCE_URI } },
    },
    async ({ pool, kwFields, booleanOpts, framework, keywordsInFullText, page, pageSize, detail }) => {
      try {
        // Only what the search uses counts: in framework mode, the terms placed in buckets
        const placed = framework ? new Set(Object.values(framework.buckets).flat()) : null;
        const used = (terms: string[]) => placed ? terms.filter(t => placed.has(t)) : terms;
        const keywords = used(pool.keywords);
        if (!keywords.length) {
          return errorResult(new Error("The search has no keyword. Only keywords can be searched in full text; MeSH headings are the same in PubMed and PubMed Central, so there is nothing for full text to add."));
        }
        const ft = fullTextFields(keywords, kwFields, keywordsInFullText);
        const build = (target: Source, fields: Record<string, string>) => framework
          ? buildFrameworkQuery(framework.key, framework.buckets, pool, fields, target)
          : buildBooleanQuery(pool, fields, booleanOpts, target);
        const pubmedQuery = build("pubmed", kwFields);
        const pmcQuery = build("pmc", ft.fields);

        let cmp = await fullTextComparison(pubmedQuery, pmcQuery);
        let articles: Article[] = [];
        if (cmp.history) {
          try {
            articles = await fullTextPage(cmp.history, page, pageSize);
          } catch (e) {
            if (!(e instanceof HistoryExpired)) throw e;
            cmp = await fullTextComparison(pubmedQuery, pmcQuery, true);
            articles = cmp.history ? await fullTextPage(cmp.history, page, pageSize) : [];
          }
        }
        const facts: FullTextFacts = {
          date: new Date().toISOString().slice(0, 10),
          keywords: keywords.length,
          fullText: ft.fullText,
          pmcTotal: cmp.pmcTotal, pubmedTotal: cmp.pubmedTotal,
          overlap: cmp.overlap, added: cmp.added, addedInPubmed: cmp.addedInPubmed, notInPubmed: cmp.notInPubmed,
          unlinked: cmp.unlinked,
          snippets: { pubmed: used(sourceQueries(pool, "pubmed")).length, pmc: used(sourceQueries(pool, "pmc")).length },
        };
        const listedTotal = cmp.listed === "added" ? (cmp.added ?? 0) : cmp.notInPubmed;
        return textResult(withPmcNotes("pmc", withDetail(withFlags({
          summary: fullTextSummary(facts),
          cautions: fullTextCautions(facts),
          methods: fullTextMethods(facts),
          pmcQuery, pubmedQuery,
          keywordsInFullText: ft.mode,
          fullTextKeywords: ft.fullText,
          pmcTotal: cmp.pmcTotal, pubmedTotal: cmp.pubmedTotal,
          overlap: cmp.overlap, added: cmp.added, addedInPubmed: cmp.addedInPubmed, notInPubmed: cmp.notInPubmed,
          ...(cmp.unlinked ? { unlinked: cmp.unlinked } : {}),
          listed: cmp.listed,
          total: listedTotal, page, pageSize,
          articles,
          ...(cmp.listed === "not-in-pubmed" ? { listNote: "Too broad to match record by record: the records listed are only those PubMed Central holds and PubMed does not." } : {}),
          searchesRun: cmp.searchesRun,
        }), detail), pmcQuery));
      } catch (e) { return errorResult(e); }
    },
  );

  // ── Where a full-text keyword matched in one PubMed Central article ────────
  server.registerTool(
    "reviewseed_pmc_passages",
    {
      title: "Where it matched in a PubMed Central article",
      description:
        "Show where the full-text keywords of a PubMed Central search matched in one article: for each keyword, how often it " +
        `occurs and the first ${PASSAGES_PER_TERM} passages around it (one a paragraph), each with the part of the article it is in ` +
        "(Title, Abstract, Keywords, a section title, or a figure or table caption). Give the keywords as `terms`, or a PubMed " +
        "Central `query` and its full-text keywords (those tagged [body] or [tw]) are used. Reads that one article's text " +
        "through NCBI's E-utilities, and only when its publisher lets PubMed Central give the text out; otherwise `status` is " +
        "\"not-allowed\" and `note` says so. PubMed Central's full-text search also reads the title, abstract and keywords but " +
        "not the reference list, and so does this. A keyword in `notFound` was not in the text read: the match may be in a " +
        "table or in supplementary material, or PubMed Central matched another form of the word. Pass `note` on to the user.",
      inputSchema: z.object({
        pmcid: z.string().regex(/^\s*(PMC)?\s*\d{1,9}\s*$/i, "a PMCID, such as PMC9302215").describe("The article, as a PMCID"),
        terms: z.array(z.string().min(1)).max(10).optional().describe("The keywords to find, as searched (a trailing * matches any ending)"),
        query: z.string().optional().describe("A PubMed Central search string; its full-text keywords are used when `terms` is not given"),
      }),
      annotations: READS_REMOTE,
    },
    async ({ pmcid, terms, query }) => {
      try {
        const id = toPmcid(pmcid.replace(/\s+/g, ""));
        const wanted = terms?.length ? terms.map(t => t.trim()).filter(Boolean) : fullTextTermsIn(query ?? "");
        if (!wanted.length) {
          // Nothing to look for, so the article is not fetched
          return textResult({ pmcid: id, url: pmcArticleUrl(id), terms: [], status: "ok", counts: {}, passages: [], notFound: [], note: passagesNote({ status: "ok", terms: [], notFound: [] }) });
        }
        const f = jatsPassages(await pmcArticleXml(id), wanted);
        return textResult({ pmcid: id, url: pmcArticleUrl(id), ...f, note: passagesNote(f) });
      } catch (e) { return errorResult(e); }
    },
  );

  // ── Emit-only translations for platforms we cannot query ───────────────────
  server.registerTool(
    "reviewseed_translate_query",
    {
      description:
        "Translate a curated term pool into the search syntax of platforms ReviewSeed CANNOT query — " +
        "Ovid (MEDLINE/Embase), Embase.com, Scopus, Web of Science, EBSCO (CINAHL/PsycINFO), ProQuest, and the " +
        "Cochrane Library. Returns one string per platform plus a per-platform note on what that syntax can't do " +
        "(Scopus and Web of Science have no thesaurus, so headings can't explode; Emtree and CINAHL headings differ " +
        "from MeSH). These strings are UNTESTED by construction — there is no API to run them against — so always " +
        "pass the caveat on to the user and tell them to verify the result count in the platform itself. Pooled " +
        "advanced-search snippets are reported under `untranslated` rather than machine-rewritten between vendors.",
      inputSchema: z.object({
        pool: poolSchema,
        kwFields: kwFieldsSchema.describe(`Per-keyword field tag; defaults to tiab. ${KW_FIELD_TAGS}`),
        platforms: z.array(z.enum(PLATFORMS.map(p => p.key) as [string, ...string[]]))
          .default([])
          .describe("Restrict to these platform keys; omit or leave empty for all of them"),
        framework: frameworkSpecSchema.optional().describe(FRAMEWORK_HINT),
      }),
      annotations: READS_LOCAL,
    },
    async ({ pool, kwFields, platforms, framework }) => {
      try {
        const m = buildTranslationMatrix(pool, kwFields, framework);
        const wanted = platforms.length ? m.platforms.filter(p => platforms.includes(p.key)) : m.platforms;
        return textResult({ ...m, platforms: wanted });
      } catch (e) { return errorResult(e); }
    },
  );

  // ── UI resource — serves the bundled HTML to the host ─────────────────────────
  registerAppResource(
    server,
    RESOURCE_URI,
    RESOURCE_URI,
    { mimeType: RESOURCE_MIME_TYPE },
    async () => {
      const html = await fs.readFile(path.join(DIST_DIR, "mcp-app.html"), "utf-8");
      return {
        contents: [{
          uri: RESOURCE_URI,
          mimeType: RESOURCE_MIME_TYPE,
          // The page carries the installation's choice of folded or open panels
          text: withViewSettings(html, viewSettings().start),
          _meta: {
            ui: {
              csp: {
                // Google Fonts (Fraunces/Inter/JetBrains Mono) — same origins the website allow-lists.
                resourceDomains: ["https://fonts.googleapis.com", "https://fonts.gstatic.com"],
              },
              // Without this, navigator.clipboard.writeText() silently no-ops in the sandboxed iframe.
              permissions: { clipboardWrite: {} },
            },
          },
        }],
      };
    },
  );

  return server;
}
