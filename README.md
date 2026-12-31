# ReviewSeed MCP App

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.25474355.svg)](https://doi.org/10.5281/zenodo.25474355)

An MCP App that renders the full [ReviewSeed](https://reviewseed.library.northwestern.edu) interface inline inside a compatible host (such as Claude). Helps researchers build systematic review and scoping review search strings across **PubMed, PubMed Central, ClinicalTrials.gov, and ERIC** — searching each source, exploring the MeSH/ERIC Thesaurus vocabulary (synonyms, scope notes, broader/narrower hierarchy), harvesting terms from records, and assembling a Boolean or ten-framework (PICO, PECO, SPIDER, PCC, and six others) search string.

Built with the [MCP Apps framework](https://apps.extensions.modelcontextprotocol.io/api/) (`@modelcontextprotocol/ext-apps`). Sibling to the [ReviewSeed website](https://github.com/nulib-ds/reviewseed) — this app mirrors the same four-source, vocabulary-explorer, ten-framework functionality as an MCP surface, plus tools (`reviewseed_vocab_search`, `reviewseed_assemble_query`) that are useful even when Claude never opens the UI.

---

## Quick start (Claude Desktop)

You need [Node.js](https://nodejs.org) 22.12 or newer (the current LTS is a good choice) and [git](https://git-scm.com). Then, in a terminal:

```bash
git clone https://github.com/SMABoundless/reviewseed-mcp-app.git
cd reviewseed-mcp-app
npm install
npm run build
pwd
```

The last command prints the folder's full path. Copy it.

In Claude Desktop, open **Settings → Developer → Edit Config** and add a `reviewseed` entry to `claude_desktop_config.json`, replacing `/absolute/path/to` with the path you copied:

```json
{
  "mcpServers": {
    "reviewseed": {
      "command": "node",
      "args": ["/absolute/path/to/reviewseed-mcp-app/dist/main.js", "--stdio"]
    }
  }
}
```

If the file already lists other servers, add `"reviewseed": { ... }` inside the existing `"mcpServers"` block; don't create a second one.

Quit and reopen Claude Desktop, then ask: *"Open ReviewSeed and search PubMed for clinician burnout and mindfulness."*

To update later, run `git pull && npm install && npm run build` in the same folder and restart Claude Desktop.

---

## What it does

When Claude calls the `reviewseed_open` tool, the host renders the ReviewSeed UI inline:

1. **Search** PubMed, PubMed Central (the only source that searches full text), ClinicalTrials.gov, or ERIC — or **paste a reference list** (PMIDs/DOIs, PMCIDs, EJ/ED numbers, NCT ids), or build a **field-specific Advanced Search**
2. **Explore the vocabulary** directly — search MeSH or the ERIC Thesaurus by heading OR synonym, expand a row for its scope note, entry terms, and broader/narrower hierarchy
3. **See what full text adds**: run a PubMed Central search beside the same search in PubMed and list only the records PubMed Central found, ready to export for screening; on any PubMed Central record, see **where it matched**, the passages around each full-text keyword
4. **Snowball** from PubMed or PubMed Central records you trust: the PubMed records they cite and the ones that cite them, the best-connected first
5. **Harvest** MeSH headings, ERIC descriptors, and author keywords from selected records
6. **Build a search string** with the Boolean Builder or one of ten frameworks (PICO, PICOS, PECO, SPICE, CIMO, SPIDER, PICo, PCC, ECLIPSE, PIRD) or a Custom builder
7. **Copy or run** the finished string directly in the source database

Every tool works standalone too — Claude can look up vocabulary or assemble a query string without ever opening the UI (see `reviewseed_vocab_search` / `reviewseed_assemble_query` below).

---

## Architecture

```
Claude / Host
    │
    ├─ calls reviewseed_open
    │       └─ host fetches ui://reviewseed/mcp-app.html
    │               └─ renders ReviewSeed React UI (iframe)
    │
    └─ UI calls (via app bridge) — or Claude calls these directly, no UI required:
            ├─ reviewseed_search            → esearch/efetch (PubMed) · Solr (ERIC) · v2 API (Trials)
            ├─ reviewseed_lookup             → resolve pasted PMIDs/DOIs/EJ-ED/NCT/titles
            ├─ reviewseed_snowball           → citation links (OpenAlex) for up to 50 PMIDs or PMCIDs → ranked PubMed records
            ├─ reviewseed_full_text_adds     → the same search in PubMed Central and PubMed, matched by NCBI's links
            ├─ reviewseed_pmc_passages       → one PubMed Central article's text → where its full-text keywords matched
            ├─ reviewseed_advanced_search    → field-specific query builder + optional run
            ├─ reviewseed_vocab_search       → MeSH (NLM SPARQL) / ERIC Thesaurus synonym search
            ├─ reviewseed_vocab_details      → scope note, entry terms, broader/narrower
            ├─ reviewseed_author_search      → everything an author published, per source
            ├─ reviewseed_assemble_query     → Boolean or 10-framework string, in the target's syntax
            ├─ reviewseed_compare_queries    → variant totals + overlap; `autoFrom` builds the tuning ladder
            ├─ reviewseed_translate_query    → emit-only syntax for Ovid/Embase/Scopus/WoS/EBSCO/ProQuest/Cochrane
            ├─ reviewseed_validate_recall    → known-item test + leave-one-out term criticality
            ├─ reviewseed_evidence_map       → concept × concept intersection counts (scoping/mapping gaps)
            ├─ reviewseed_lint_query         → PRESS-mapped syntax/quirk audit of a search string
            ├─ reviewseed_hedges             → published study-design filters, with citations
            ├─ reviewseed_protocol           → PRISMA-S search protocol + which terms the seeds support
            ├─ reviewseed_receipt            → fingerprint a strategy; diff a saved receipt against today
            ├─ reviewseed_export_records     → RIS/BibTeX/CSV for Covidence, Rayyan, Zotero + PRISMA counts
            ├─ reviewseed_terminology_drift   → can a heading even reach the years you're searching?
            └─ reviewseed_crosswalk          → candidate ERIC descriptors for a MeSH heading (never a mapping)
```

**Tools exposed:**

| Tool | Typically called by | Description |
|---|---|---|
| `reviewseed_open` | Claude | Opens the UI in the host |
| `reviewseed_search` | UI or Claude | Search PubMed / PubMed Central / ERIC / ClinicalTrials.gov. A PubMed Central result carries `coverageNote` and `openInPmc`. `detail: "brief"` drops abstracts and all but three authors, for roughly a quarter of the size (also on lookup, advanced search and author search) |
| `reviewseed_lookup` | UI or Claude | Resolve pasted citations to records. Anything that produced no record comes back in `unmatched`: an identifier the source has no record for, an entry with no identifier it accepts, or one that could not be checked because the request failed |
| `reviewseed_snowball` | UI or Claude | Snowball from up to 50 PubMed or PubMed Central records (PMIDs or PMCIDs): the works they cite and the works that cite them, read from OpenAlex, ranked by how many of the seeds each is linked to and returned as ordinary PubMed records. Reports seeds OpenAlex does not hold, seeds whose citing list was cut, and a methods paragraph |
| `reviewseed_full_text_adds` | UI or Claude | Runs a search in PubMed Central with keywords in full text and in PubMed with keywords in title and abstract, and lists the PubMed Central records the PubMed search misses, a page at a time, with a summary, cautions and a methods paragraph. `keywordsInFullText` chooses which keywords go to full text |
| `reviewseed_pmc_passages` | UI or Claude | Reads one PubMed Central article's text and shows where a search's full-text keywords matched: how often each occurs, and the first three passages around it with the part of the article each is in. Only where the publisher lets PubMed Central give the text out |
| `reviewseed_advanced_search` | UI or Claude | List field options, or assemble + run a multi-row field query |
| `reviewseed_vocab_search` | UI or Claude | Search MeSH / ERIC Thesaurus by heading or synonym |
| `reviewseed_vocab_details` | UI or Claude | Scope note, entry terms, broader/narrower for a heading. Works from the label alone; an empty scope note says why |
| `reviewseed_author_search` | UI or Claude | Everything an author published in the chosen source |
| `reviewseed_assemble_query` | UI or Claude | Build a Boolean or framework string from a term pool — headless-friendly. Boolean mode is ONE concept (keywords and headings OR'd); use a framework for several concepts |
| `reviewseed_compare_queries` | Claude | Run 2–6 variants against one source: real totals plus sample-unique ids. Pass `autoFrom` with a pool to generate the standard **tuning ladder** — as built, headings only, free text only, broadened, narrowed, AND'd — with unbuildable rungs reported, not dropped. Pass `framework` to keep a multi-concept query's structure |
| `reviewseed_translate_query` | Claude | Translate a pool into seven platforms ReviewSeed **cannot** query. Emit-only and therefore untested — always pass the caveat on. Pass `framework` to AND the concepts instead of OR'ing the whole pool |
| `reviewseed_validate_recall` | Claude | Does the query retrieve the seeds it was built from? Reports misses, and optionally which terms are load-bearing for recall (pass `framework` for a multi-concept query; a concept's only term is reported untestable, not prunable) |
| `reviewseed_evidence_map` | Claude | Concept × concept counts for a scoping/mapping review — read the zeros, not the big numbers |
| `reviewseed_lint_query` | Claude | Deterministic audit of a search string, mapped to the six PRESS domains — plus what it deliberately did *not* check |
| `reviewseed_hedges` | Claude | Published methodological filters (both Cochrane trial filters, NLM systematic reviews, ERIC/CT.gov limits) with publisher, citation and a `validated` flag — attaches one to a query on request |
| `reviewseed_protocol` | Claude | The citable record of a strategy — database and platform, query as sent, every term with its provenance, limits, vocabulary editions, searches run — plus a term-yield report. Its output is what `reviewseed_receipt` takes |
| `reviewseed_receipt` | Claude | Fingerprints a strategy for a review update, and diffs a saved receipt against a fresh one — refusing to compare two *different* searches |
| `reviewseed_export_records` | Claude | RIS / BibTeX / CSV for a screening tool, deduped with the dropped ids listed, plus PRISMA identified counts and the numbers it can't know. Pass full records, not brief ones: `authorsNote` lists any that arrived with a shortened author list |
| `reviewseed_terminology_drift` | Claude | When NLM created each heading, and the earlier heading to use for years before that — a gap in the indexing, not the literature |
| `reviewseed_crosswalk` | Claude | Candidate ERIC descriptors for MeSH headings, with evidence and tiered confidence. **Candidates, not a mapping** — no official MeSH–ERIC crosswalk exists |

### Source layout

```
server/
  types.ts            unified Article/Pool/VocabRow types across all 4 sources
  rate-limit.ts        shared ~2.85 req/sec limiter factory (one instance per upstream API)
  pubmed.ts            E-utilities: esearch/efetch, PUBMED_FIELDS, lookup, author search
  pmc.ts               PubMed Central through E-utilities (db=pmc): search, lookup, author search;
                        a record that is also in PubMed is read with pubmed.ts's reader
  pmc-syntax.ts        PMC's query syntax, pure: field tags, PMC_FIELDS, the tags PMC misreads, the coverage note
  mesh.ts               NLM SPARQL: vocab search, scope note, entry terms, hierarchy
  eric.ts               ERIC Solr API: search, lookup, ERIC_ADV_FIELDS, term formatting
  eric-thesaurus.ts    ships the annual Use-For/broader/narrower snapshot (see assets/) — ERIC's
                        API has no thesaurus endpoint, so this is a same-origin static asset
  trials.ts             ClinicalTrials.gov v2 API: search (token-paged), lookup, CT_ADV_FIELDS
  query.ts              FRAMEWORKS (all 10 + Custom) + buildBooleanQuery/buildFrameworkQuery —
                        pure, shared between the server tool and the browser UI's live preview
  protocol.ts           buildSearchProtocol: the serializable record every report reads
                        (pool + selections + provenance + search log), pure, injected clock
  snowball.ts           snowballing's pure half: ranks candidates by the seeds they link to, and
                        writes the methods paragraph. Shared with the website
  openalex.ts           the citation links between PubMed records, and records' citation counts,
                        read from OpenAlex. Its own adapter, optional OPENALEX_API_KEY
  citations.ts          adds OpenAlex citation counts to PubMed and PubMed Central search results
  full-text.ts          what full text adds, the pure half: which keywords go to full text, and the
                        summary, cautions and methods paragraph. Shared with the website
  full-text-run.ts      one comparison on NCBI's history server: both searches, the links between
                        them, and the PubMed Central records left over
  passages.ts           where a full-text keyword matched in one PubMed Central article, read from
                        its XML with a small tag walker; pure. Shared with the website
  snowball-run.ts       one snowballing: links -> ranking -> the top candidates fetched from
                        PubMed, so they come back as ordinary records with MeSH
  lookup.ts             which pasted references produced no record, and why — not-found vs.
                        unrecognised; pure, shared by the three lookups and the paste panel
  libkey.ts             LibKey.io full-text URLs. Universal form only — the library-pinned
                        form would override each reader's own institution
  crosswalk.ts          MeSH -> ERIC candidates with tiered confidence. Only a shared label rates
                        `strong`: ERIC folds Mindfulness into Metacognition and Asthma into Diseases
  variants.ts           the tuning ladder: neighbouring versions of a query, built by the real
                        query builder, with unbuildable rungs reported rather than dropped
  drift.ts              MeSH dateIntroduced/historyNote -> terminology-gap verdicts. The
                        predicates older docs name (dateCreated, previousIndexing) do NOT exist
  author-names.ts       "Doe JA" → "Doe, JA" for RIS and BibTeX; groups kept whole (shared with the website)
  export.ts             RIS/BibTeX/CSV for screening tools — CRLF, two-space RIS tags, braced
                        BibTeX titles; dedup by normalised DOI then accession; PRISMA counts
  receipt.ts            fingerprints the reproducible parts of a strategy (not totals, not ids,
                        not render time) and diffs a saved receipt against a fresh one
  hedges.ts             10 published methodological filters with publisher, citation, trade-off
                        and an honest `validated` flag — every string verified live (2026-08-01; Cochrane trial filters 2026-11-10)
  lint.ts               15 deterministic search-lint rules mapped to the six PRESS domains,
                        plus the list of what it deliberately does NOT check
  translate.ts          emit-only vendor syntax for the 7 platforms ReviewSeed can't query —
                        strings a human pastes, never executed here, so the caveat travels with them
  instructions.ts       what a client reads on connecting: the sources, the usual path and which
                        tool is for what. Names every tool, under 2,000 characters
  http-access.ts        who may use the server over HTTP: where it listens, and its secret
server.ts               registers all 22 tools + the UI resource
main.ts                 HTTP (Express) / stdio entry point + REST fallback (/api/search, /api/lookup, /api/vocab)
src/mcp-app.tsx          the React UI (source switcher, 4 input modes, vocab explorer, both builders)
```

**Deliberately deferred** (present on the website, not yet in this app): the sampled-facets system —
draggable year histogram, rate-limited background enrichment, ERIC's full 9-group facet rebuild, and
PubMed's Filters checkboxes (article type / species / sex / age / language). It's a large,
performance-tuned, highly source-specific subsystem; `reviewseed_advanced_search` covers the same
ground for tool-driven use (e.g. `pt` / `publicationtype` / `Phase` field rows) without the UI.

---

## Development

### Prerequisites

- Node.js 22.12+ (the build and dev tooling require it)
- npm

### Install

```bash
cd reviewseed-mcp-app
npm install
```

### Dev mode (watch + rebuild)

```bash
npm run dev
```

This runs Vite in watch mode (rebuilds the UI on changes) and starts the MCP server with `tsx watch`.

### Production build

```bash
npm run build
```

Outputs:
- `dist/mcp-app.html` — bundled single-file React UI (served as the `ui://` resource)
- `dist/main.js` / `dist/server.js` / `dist/server/*.js` — compiled MCP server
- `dist/server/assets/eric-thesaurus-2025.json` — the shipped ERIC Thesaurus snapshot

> **Do not delete `dist/` in a clone that a host is configured against.** Unlike most
> projects, `dist/` here is not a disposable artifact — MCP hosts spawn `dist/main.js`
> directly by absolute path (see the Claude Desktop config below), so removing it makes the
> server vanish mid-session with "Server disconnected / Could not attach". If you do clear
> it, `npm run build` and restart the host. The tests never need `dist/` — they run against
> source via `tsx`, and the integration harness stands in a placeholder `dist/mcp-app.html`
> only when one is absent.

### Preview pages

```bash
npm run build && npm run preview   # writes dist/preview/*.html
open dist/preview/all.html         # every state stacked, as in a chat; add #open for panels that start open,
                                   # #save for a host that accepts downloads, or #open-save for both
```

Each page shows the built panel with made-up data and plays the host's part, so the panel can be looked at and
clicked through in a browser with no host and no network: `search`, `search-empty`, `lookup`, `open` and so on.
The panel's own searches and vocabulary lookups are answered from the same made-up data. This checks layout and
the folded line only; links, the clipboard and frame resizing still need a real host. The script fails when a tool
that renders the panel has no page, and CI runs it after the build.

### Tests

```bash
npm test            # type-check (tests included) + unit and integration tests, offline, a few seconds
npm run test:live   # 7 smoke tests against the real PubMed, NLM, ERIC, ClinicalTrials.gov and OpenAlex APIs
```

`npm test` also runs on every push and pull request (see `.github/workflows/ci.yml`). Details are in [tests/README.md](tests/README.md).

### Start server (after build)

```bash
# HTTP transport (this computer only, unless a secret is set: see below)
node dist/main.js

# stdio transport (for local Claude Desktop use)
node dist/main.js --stdio
```

The HTTP server listens on `http://127.0.0.1:3001/mcp` by default. Override the port with the `PORT` environment variable.

#### Who can reach the HTTP server

| `MCP_AUTH_TOKEN` | Who can connect |
|---|---|
| not set | This computer only. Requests addressed to any other name, and requests from web pages or browser extensions, are refused |
| set (16 characters or more) | Any computer, but every request to `/mcp` and `/api` must carry the secret, as `Authorization: Bearer <secret>` or `?key=<secret>` |

`openssl rand -hex 32` makes a suitable secret. Set `HOST` to choose the address to listen on yourself. Without a secret, the server will not start on an address other computers can reach, or on Render. The stdio transport is not affected.

---

## Connecting to Claude Desktop

### HTTP transport (local)

Run `node dist/main.js` then add to `~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "reviewseed": {
      "url": "http://localhost:3001/mcp"
    }
  }
}
```

### stdio transport (local, no server process)

```json
{
  "mcpServers": {
    "reviewseed": {
      "command": "node",
      "args": ["/absolute/path/to/reviewseed-mcp-app/dist/main.js", "--stdio"]
    }
  }
}
```

### Claude Code CLI

```bash
claude mcp add reviewseed --transport http http://localhost:3001/mcp
```

---

## Publishing to the MCP Registry

To list this server in the [MCP Registry](https://registry.modelcontextprotocol.io):

1. Deploy the server to a hosting provider (Railway, Fly.io, Render, etc.)
2. Install the registry publisher CLI: `make publisher` (see [registry repo](https://github.com/modelcontextprotocol/registry))
3. Run `./bin/mcp-publisher` and authenticate via GitHub OAuth or DNS verification
4. Provide your server's public URL (`https://your-app.example.com/mcp`)

---

## APIs

All public, no API key required for standard use:

- [NCBI E-utilities](https://www.ncbi.nlm.nih.gov/books/NBK25500/) — PubMed and PubMed Central (`db=pmc`). Unauthenticated rate limit 3 req/sec.
- [NLM MeSH Lookup / SPARQL](https://id.nlm.nih.gov/mesh/) — vocabulary explorer.
- [ERIC](https://eric.ed.gov/?api) (`api.ies.ed.gov/eric/`) — no sort, no DOI field, no author-keyword field.
- [ClinicalTrials.gov v2](https://clinicaltrials.gov/data-api/api) — Essie `AREA[...]` query syntax, token-based paging.
- [OpenAlex](https://developers.openalex.org/) — citation links, for snowballing, and citation counts on search results. Without a key, requests share a small daily allowance with everyone on the same IP address.

Optional: set `NCBI_API_KEY` (free, from your [NCBI account settings](https://account.ncbi.nlm.nih.gov/settings/))
in the server's environment to raise the limit for PubMed and PubMed Central to 10 req/sec — the server then paces at ~9/sec instead of ~2.85.
For Claude Desktop, add it under the `"reviewseed"` entry's `"env"` in `claude_desktop_config.json`. Unset, nothing changes.

Optional: set `OPENALEX_API_KEY` (free, from [openalex.org/settings/api-key](https://openalex.org/settings/api-key)) the same way.
It gives this install its own daily allowance for snowballing and citation counts, ten times the shared one. Unset, snowballing still works
until the shared allowance for your IP address runs out, and then says so.

Optional: set `REVIEWSEED_CITATION_COUNTS=off` to stop asking OpenAlex for citation counts on search results.

Optional: set `REVIEWSEED_TIMEOUT_MS` to change how long a request to a database may take, reply included (default
30000, 30 seconds). `REVIEWSEED_MESH_TIMEOUT_MS` does the same for NLM's MeSH service. Citation counts keep their own
8 seconds, so that a search is never held up for them.

### When a database does not answer

A failed request is never counted as finding nothing. A recall check stops with the reason instead of reporting 0%, an
evidence map leaves the cell empty (`null`) instead of showing a gap, a citation lookup lists the entry as not checked
instead of not found, and a terminology drift check says which headings NLM did not answer for. A search that was
refused or dropped is tried once more where that usually helps; one that ran out of time is not.

### Citation counts on search results

PubMed and PubMed Central records returned by `reviewseed_search`, `reviewseed_advanced_search`,
`reviewseed_author_search` and `reviewseed_lookup` carry `citations`: the record's count in OpenAlex
(`cited_by_count`). The panel shows it at the end of the record's details line ("· 186 citations in OpenAlex"), in
the wording snowballing uses. ERIC and ClinicalTrials.gov records get none.

- **Cost.** One OpenAlex request for a page of up to 50 records, $0.0001. Counts are kept for an hour, so paging back
  asks nothing.
- **Never in the way.** The request is tried once, with an 8-second limit. If it fails, the records come back as
  usual, without counts, and `citationsNote` says why (the panel shows it above the list). Once OpenAlex reports less
  than $0.02 of the day's allowance left, counts stop and the rest is kept for snowballing.
- **What a count is.** OpenAlex's count; other indexes count differently, and a Cochrane review's count covers all
  its versions. A record OpenAlex does not hold yet, such as one added to PubMed in the last day or two, has none.
- The website does the same, with one request a page of ten (`docs/REQUIREMENTS.md` §6.4.6 there).

### PubMed Central

PubMed Central (`source: "pmc"`) is the one source here that searches the full text of articles. It is offered as an
addition to a PubMed search, never as a replacement: it holds about 28% of PubMed's records (checked December 2026),
mostly from recent years. Every PubMed Central result says so in `coverageNote`, and the panel shows the same note
above the results and beside a built query.

- **Records.** A record's key (`pmid`, the key every source uses) is its PMCID. About ten in eleven records are also
  in PubMed; those carry the PMID in `pubmedId`, and their abstract, MeSH headings, author keywords and publication
  types are read from the PubMed record, since PMC's own XML has no MeSH. A record PubMed Central holds on its own
  is read from PMC's XML: abstract and author keywords, no headings.
- **Full text is searched, and read one article at a time only on request.** E-utilities is one of the routes PMC
  approves for automated use. Searches never fetch article text. **Where it matched** (below) reads one article
  when a reader asks, and shows a few passages from it with a link to the article; nothing fetches text in bulk, and
  nothing here redistributes an article. Article licences vary.
- **Field tags.** A keyword is searched in title and abstract (`[tiab]`) unless it is set to full text (`[body]`),
  one keyword at a time. The builder never writes a keyword with no tag, because PMC's All Fields also searches
  reference lists: a term matches every article that merely cites a paper with that term in its title.
- **Tags that mean something else.** PMC has no `[pt]`, `[ab]`, `[ot]`, `[doi]` and several other PubMed tags. It
  does not reject them; it searches All Fields instead, without saying so. `[tw]` searches the full text there, not
  the title, abstract and headings as in PubMed. `reviewseed_lint_query` reports each of these (`pmc-field-tag`),
  and a term with no tag (`pmc-reference-lists`). The advanced search offers only tags PMC has.
- **No methodological filters.** The published PubMed filters rest on tags PMC lacks, and none has been validated
  against it, so `reviewseed_hedges` lists none for `pmc` and refuses to attach one.
- **The tuning ladder** runs a full-text rung ("Free text broadened to full text") in place of the All Fields rung.
- **Lookup** takes PMCIDs, PMIDs and DOIs. A PMID or DOI whose article PubMed Central does not hold is reported
  in `unmatched`.
- **Exports** give the PMCID as the accession number and name the database as PubMed Central.

These facts were checked against the live service in December 2026; PMC's own documentation of its search fields
is thin, so the lists in `server/pmc-syntax.ts` come from testing each tag.

### What full text adds

`reviewseed_full_text_adds`, and the panel's **What full text adds** button in PubMed Central mode, run one search
twice: in PubMed Central with keywords searched in the full text of articles (`[body]`), and in PubMed with keywords
in title and abstract. The report lists only the PubMed Central records the PubMed search did not retrieve, split
into those that have a PubMed record the search missed and those that are not in PubMed at all. By default the keywords already tagged `body` go to full text, or every
keyword when none is; `keywordsInFullText` overrides that. No date or other limits are applied to either search.

- **Matching** uses NCBI's history server and its links between PubMed and PubMed Central records, so the records
  never pass through the app: each search is saved on NCBI's server and the sets are combined there. NCBI links at
  most 10,000 records at a time (above that it returns a short set without saying so), so the counts are checked
  first and the link runs from whichever side is under the limit. When both are over it, only the PubMed Central
  records with no PMID can be known to be added, and the report says so.
- **New records**: NCBI links and the `pubmed[sb]` subset lag for the newest PubMed Central records. A record counted
  as added that has a PMID but no link yet is checked by its PMID against the PubMed search, up to 200 of them; above
  that the report says how many could not be checked.
- **Paging** reuses the saved sets, one search per page, for 30 minutes; an expired set reruns the comparison.
- The panel exports all added records (up to 2,000, the most relevant first) as RIS, BibTeX or CSV.

The summary, cautions and methods paragraph come from `server/full-text.ts`, pinned for both repos by
`tests/fixtures/full-text-parity.json`.

### Where it matched

On a PubMed Central list from a search with keywords in full text (tagged `[body]` or `[tw]`), each record has a
**Where it matched** button; `reviewseed_pmc_passages` does the same for Claude. It reads that one article's XML
through E-utilities and shows, for each full-text keyword, how often it occurs and the first three passages around it
(at most one a paragraph), each labelled with the part of the article it is in.

- **What is read.** The title, abstract, keywords, the body's paragraphs and the captions of figures and tables:
  what PubMed Central's `[body]` search reads. Not the reference list, which `[body]` leaves out too (checked December
  2026: a word found only in an article's references does not retrieve it; words only in its abstract or keywords do).
- **Matching.** Any case, spaces and hyphens alike between words, a trailing `*` for any ending, whole words otherwise.
  A keyword not found is named, with the likely reasons: a table, supplementary material, or another form of the word.
- **Withheld text.** NCBI gives out an article's text only when its publisher allows it; otherwise its XML says so,
  and the box says the passage cannot be shown and links to the article.
- **Never in bulk.** One article per click; the list itself never fetches text.

The finder is `server/passages.ts`, pinned for both repos by `tests/fixtures/passages-parity.json`.

### Snowballing

`reviewseed_snowball` takes up to 50 seeds, as PMIDs or as PMCIDs for PubMed Central records, and returns the PubMed
records they cite (backward) and the PubMed records that cite them (forward), ranked by how many of the seeds each is
linked to; ties go to the record with more links, then the more cited. In the panel, tick records on a PubMed or
PubMed Central list and press **Snowball from N**. The
candidates are ordinary records with MeSH headings and keywords, so they are harvested like any others, and each says
how it is linked ("cited by seeds 1 and 4; cites seed 2"). **Back to the seeds** returns to the list it was run from.

- **Where the links come from.** OpenAlex. PubMed's own citation links cover about half as many citing records and
  often hold no reference list. OpenAlex's links are about a day behind PubMed (measured December 2026).
- **PubMed only.** A candidate is taken only if it has a PubMed record, because that is where its MeSH headings come
  from. Books, theses, preprints and journals PubMed does not index are left out. `snowball.citedNotInPubmed` counts
  the cited works dropped for that reason (they were never candidates); `snowball.notReturnedByPubmed` is a different
  count, the ranked candidates PubMed returned no record for. ERIC and ClinicalTrials.gov records cannot be snowballed.
- **From PubMed Central.** A PubMed Central record is a seed by its PMCID, which OpenAlex resolves as readily as a PMID
  (60 of 60 in a test in December 2026, one of them with no PMID), so records PubMed does not hold can be seeds too.
  The candidates are PubMed records all the same: the panel shows them as a PubMed list, and **Back to the seeds**
  returns to the PubMed Central list. A seed is never listed as a candidate under its PMID, and the methods paragraph
  names the seeds as PubMed Central records.
- **Heavily cited seeds are cut.** Up to 1,000 citing records are read for each seed, the most cited first
  (`citationsPerSeed`; `citingOrder: "newest"` takes the newest instead). This is the OpenAlex MCP app's default too:
  a lower one, taken most cited first, leaves out the newest citing records. `snowball.notes` names the seeds cut.
- **Later versions.** OpenAlex keeps the versions of a work as one record and gives it the newest version's PMID, so
  a 2019 seed that cited a Cochrane review can come back "citing" its 2025 update. A record PubMed dates more than a
  year after a seed listed as citing it carries a `note` in `snowball.links`, shown under the record in the panel.
- **Citation counts.** Each record's line in the panel ends with its count in OpenAlex ("757 citations in
  OpenAlex"), also given as `citations` in `snowball.links`. The count comes with the citation links, so it costs no
  extra request. It is OpenAlex's count, and other indexes count differently (Google Scholar usually higher); a
  Cochrane review's count covers all its versions. Records are still ranked by seeds first; the count only breaks ties.
- **Seeds with no citation data** are listed in `seedsNotFound` and named in the panel, and the rest are still read.
- **When OpenAlex falters.** A network failure, a 429 or a server error is tried once more before the tool gives up,
  because a snowballing is several requests and one passing 504 would otherwise throw the rest away.
- **Retracted records are not left out.** They come back flagged, as everywhere else.
- **For the write-up.** `snowball.methods` is a paragraph saying what was searched, when, from how many seeds and with
  what limits. The panel shows it under "For your methods section" with a copy button, followed by
  `snowball.reference`: the reference OpenAlex asks to be cited. OpenAlex's data is CC0, so citing it is a courtesy
  it asks for and not a condition.
- **Cost.** One OpenAlex request for the seeds, one for every 200 cited works, and one per seed for every 200 citing
  records read: about a dozen requests for ten ordinary seeds and up to five for one cited a thousand times or more,
  at $0.0001 each against OpenAlex's daily allowance.

The ranking and the wording are shared with the website and pinned by `tests/fixtures/snowball-parity.json`.

### Retracted and withdrawn records

A PubMed record whose publication types say it is retracted carries a **Retracted** badge on its card, and the
record-returning tools add `flags` to it and a `flaggedSummary` to the result. A retraction notice and an
expression-of-concern notice are marked too, as notices about another paper. A title stamped `RETRACTED:` or
`WITHDRAWN:` is flagged on any source. A citation lookup leaves retracted and withdrawn records unticked, so a
retracted seed is harvested only on purpose, and a folded panel shows the count.

This reads only what the record itself says. ERIC and ClinicalTrials.gov records have publication types of their
own (ERIC's are document kinds, a trial's are its study type and phase), but none that marks a retraction, and
an article that an expression of concern was published *about* is not detected, so no badge is not proof that a
record is sound. The panel says so above ERIC and ClinicalTrials.gov results.

A PubMed Central record that is also in PubMed is checked from its PubMed publication types. One that PubMed Central
holds on its own is flagged only when its title is stamped, and the panel says so above PubMed Central results.

### Exporting records from the panel

Tick records in the results list, then choose **RIS**, **BibTeX** or **CSV** above the list. The file is the same
one `reviewseed_export_records` makes, deduplicated by DOI then accession, and the host is asked to save it. Where
a host refuses the download, the panel offers the file's text to copy instead. Only the ticked records on the page
shown are exported, not the whole result set; a citation lookup ticks everything it found, so a pasted reference
list can be exported in one click.

Author names are written "Last, First", as RIS and BibTeX ask, from whatever form the database gives: PubMed's
"Doe JA", ERIC's "Jane Doe", a ClinicalTrials.gov official's "Jane Doe, MD". Groups stay whole. ERIC and
ClinicalTrials.gov do not mark which part is the surname, so there it is taken to be the last word, which is wrong for
some names of two surnames. A search result carries up to 100 authors a record; a longer list ends in "et al." and the
export says so. The CSV keeps names as the database writes them.

### Folded panels

A conversation that runs several searches fills with panels. Panels opened by `reviewseed_search`,
`reviewseed_lookup` and `reviewseed_advanced_search` start folded to one line: the source, what was asked, the
record count, the size of the term pool, and a flag when nothing was found or pasted entries went unmatched.
Click the line to open the panel or fold it again; the pool, ticked records and the page reached are kept, and the
choice is remembered for that panel where the host allows storage. `reviewseed_open` always starts open.

Set `REVIEWSEED_VIEWS_START=open` in the server's environment (the same `"env"` block) to make every panel start
open instead.

---

## Citing

To cite the app, use the DOI [10.5281/zenodo.25474355](https://doi.org/10.5281/zenodo.25474355), which always resolves to the latest release; each release on [Zenodo](https://doi.org/10.5281/zenodo.25474355) also has a DOI of its own. GitHub's "Cite this repository" button gives the same record from [CITATION.cff](CITATION.cff).

## License

Licensed under the [Apache License, Version 2.0](LICENSE).

Copyright 2026 Steven M. Adams.
