# ReviewSeed MCP App — test suites

```bash
npm test              # fast, offline, deterministic — run this constantly
npm run test:live     # hits the real APIs — run before releases / when upstream may have changed
npm run snapshot      # regenerate the generated fixtures after changing shared config/parsers
```

`npm test` typechecks the app and these tests (`npm run typecheck:test` does that step alone), then runs the unit + integration suites (879 tests, a few seconds, no network).

## Layout

| Path | What it covers | Network |
|---|---|---|
| `unit/query-internals.test.ts` | Query-builder edge cases local to this repo; framework config invariants | none |
| `unit/parity.test.ts` | **Cross-repo** — query assembly (Boolean + framework) | none |
| `unit/formatter-parity.test.ts` | **Cross-repo** — per-source term formatters | none |
| `unit/shared-surface.test.ts` | **Cross-repo** — field lists + framework config snapshot | none |
| `unit/parser-parity.test.ts` | **Cross-repo** — upstream-response parsers, including PubMed's book and chapter records | none |
| `unit/protocol.test.ts` | **Cross-repo** — the Search Protocol object (reporting foundation) | none |
| `unit/term-yield.test.ts` | **Cross-repo** — the term-yield analysis over a protocol object | none |
| `unit/lint-parity.test.ts` | **Cross-repo** — the 19 lint rules + PRESS domain mapping | none |
| `unit/hedge-parity.test.ts` | **Cross-repo** — methodological filters: how they attach, and that provenance is present | none |
| `unit/receipt-parity.test.ts` | **Cross-repo** — receipt fingerprints and the re-run diff, incl. the refusal to compare different strategies | none |
| `unit/export-parity.test.ts` | **Cross-repo** — RIS/BibTeX/CSV bytes, TeX escaping, dedup, PRISMA counts | none |
| `unit/upstream.test.ts` | Requests to the databases: time limits, dropped and unreadable replies, and when a list stops asking (against a server on this machine) | none |
| `unit/drift-parity.test.ts` | **Cross-repo** — MeSH history-note parsing and terminology-drift verdicts | none |
| `unit/variant-parity.test.ts` | **Cross-repo** — the tuning ladder's rungs and its skip list | none |
| `unit/crosswalk-parity.test.ts` | **Cross-repo** — MeSH↔ERIC candidates and their confidence tiers | none |
| `unit/flags-parity.test.ts` | **Cross-repo** — retraction and withdrawal flags, their wording, the pulled-record summary and the per-source coverage note | none |
| `unit/lookup-parity.test.ts` | **Cross-repo** — which pasted entries a citation lookup reports as unmatched, why, and how they are counted | none |
| `unit/snowball-parity.test.ts` | **Cross-repo** — snowballing: how candidates are ranked by the seeds they link to, how a link and a citation count read in words, which records are later versions of the work a seed cited, and the summary and methods paragraph | none |
| `unit/full-text-parity.test.ts` | **Cross-repo** — what full text adds: which keywords go to full text, and the summary, cautions and methods paragraph | none |
| `unit/passages-parity.test.ts` | **Cross-repo** — where a full-text keyword matched in one PubMed Central article: the keywords a query searches in full text, the passages found in made-up article XML, and the note beside them | none |
| `unit/full-text-run.test.ts` | One full-text comparison against a fake NCBI history server (`helpers/fake-ncbi.ts`): both link routes, the too-broad case, new records not yet linked, paging and an expired set | stubbed |
| `unit/snowball.test.ts` | Snowballing's own parts: cleaning the seeds given (PMIDs, and PMCIDs for PubMed Central records), and the folded panel's wording | none |
| `unit/libkey-parity.test.ts` | **Cross-repo** — LibKey.io link building, and that no URL pins a library | none |
| `unit/vocab-parity.test.ts` | **Cross-repo** — MeSH vocabulary fetchers + the slow-lookup rule | none |
| `unit/translation-parity.test.ts` | **Cross-repo** — emit-only vendor syntax (Ovid, Embase.com, Scopus, WoS, EBSCO, ProQuest, Cochrane) | none |
| `unit/match.test.ts` | `matchedVia` word-boundary matching, truncated terms (`acceptab*`), words inside author keywords, regex escaping, immutability | none |
| `unit/eric-thesaurus.test.ts` | Shipped ERIC Thesaurus snapshot: synonym search, ranking, hierarchy | none (local asset) |
| `integration/tools.test.ts` | Real MCP client ↔ server over `InMemoryTransport`, all HTTP stubbed | stubbed |
| `integration/failures.test.ts` | A database that does not answer never reads as "nothing found": recall, evidence map, query comparison, citation lookup, MeSH search, terminology drift, and the time limits | stubbed |
| `integration/citations.test.ts` | OpenAlex citation counts on search results: one request a page by PMID or PMCID, counts kept between calls, a `citationsNote` and no retry when OpenAlex fails, no request below the allowance kept for snowballing, none for ERIC, all four record-listing tools, `REVIEWSEED_CITATION_COUNTS=off` | stubbed |
| `integration/http-access.test.ts` | Who can reach the HTTP server: starts the real `main.ts` and checks where it listens, the secret, and that other names, web pages and other computers are refused | this machine only |
| `live/smoke.test.ts` | Upstream API contracts still match what the adapters parse | **real** |

## Cross-repo parity (the important part)

Much of this repo's server code was originally ported verbatim from the website, so the
two drift easily — every bug in the 2026-07-26 QA cycle existed in both, and building
these checks immediately surfaced two more (a missing PubMed field here, and divergent
MeSH/keyword handling there).

**This repo owns the canonical fixtures.** The website reads them directly and **skips
loudly** (never silently passes) if this repo isn't checked out — they're deliberately not
duplicated, since a stale copy would pass green while out of sync. Point elsewhere with
`REVIEWSEED_MCP_APP=/path/to/reviewseed-mcp-app`.

Different kinds of shared surface need different fixture shapes:

| Fixture | Shape | Why |
|---|---|---|
| `query-parity.json` | input → expected string | **Behavior.** Pin the expected output independently of both implementations. |
| `formatter-parity.json` | input → expected string | Same, for the leaf term formatters (`ericKwTerm`, `ctMeshTerm`, `*AssembleTerm`…). |
| `shared-surface.json` | **generated** snapshot | **Data** (field lists, framework config). Compared directly — no hand-maintained third copy, so adding a field to one repo and not the other fails immediately. |
| `parser-inputs.json` + `parser-expected.json` | canned upstream bytes → expected `Article` | **Parsers.** Feeding byte-identical payloads to both is the only way to separate real divergence from an upstream difference. |
| `vocab-inputs.json` + `vocab-expected.json` | canned NLM payloads → expected `VocabRow[]` / details | **Fetchers.** Same reasoning as the parsers: these functions fetch, so byte-identical canned payloads are the only way to tell divergence from an upstream difference. Routes match on a URL substring; the three SPARQL uses are discriminated by text inside the encoded query. |
| `translation-parity.json` | input → expected string | **Behavior, hand-pinned.** These strings are pasted into platforms ReviewSeed cannot execute, so a human must pin the vendor syntax; a generated snapshot would ratify a typo forever. The roster itself lives in `shared-surface.json` (data), so the two apps can't offer different menus. |
| `flags-parity.json` | record → flag kinds; records → summary; source → coverage note | **Behavior.** The load-bearing cases are the ones that must not flag: a title that merely contains "retracted" or "withdrawn" is an ordinary record. Also pins the badge wording, and that a notice about another paper is marked but not counted as pulled. |
| `snowball-parity.json` | seeds + their links → ranked candidates; links → words; a citation count → words; links + years → later-version note; facts → summary and methods paragraph | **Behavior.** The order is the thing pinned: more seeds, then more links, then more cited, then the lower PMID, so two runs and two repos agree. A seed that cites another seed is not a candidate, and an unread seed keeps its number. The methods paragraph names seeds from PubMed Central as such, alone or beside PubMed seeds. Does not pin how the links are read from OpenAlex; each repo tests that against canned OpenAlex replies. |
| `passages-parity.json` | queries → full-text keywords; article XML + keywords → status, counts, passages, keywords not found, note | **Behavior.** Pins which parts of an article are read (title, abstract, keywords, body, captions; not references), the section each passage is labelled with, how a passage is cut, one passage a paragraph and three a keyword, hyphens and truncation, entities, and the withheld and empty cases. |
| `full-text-parity.json` | keywords → full-text fields; facts → summary, methods paragraph, cautions | **Behavior.** The wording reaches a methods section, so every number form is pinned: one record, none, all, the split between records in PubMed and records not in it, the search too broad to match, and records too new to be linked. Does not pin the E-utilities calls; each repo tests those against a fake history server. |
| `lookup-parity.json` | pasted text + lookup outcome → unmatched report | **Behavior.** The load-bearing rule is that nothing pasted goes unaccounted for: every entry either produced a record or is listed once, as `not-found` or `unrecognised`. Patterns are stored as `{source, flags}` with `g` on purpose, to keep the regression where a global pattern skipped every second entry. Does not pin how each source finds identifiers. |
| `libkey-parity.json` | record → LibKey URL or null | **Behavior.** The load-bearing case is that no URL embeds a library id: Third Iron's pinned form overrides the reader's own affiliation, so it would give a visitor from another institution our holdings. Also pins that ERIC accessions and NCT ids yield null rather than a dead-end link. |
| `crosswalk-parity.json` | thesaurus fragment → tiered candidates | **Behavior.** The fragments are real, and two cases exist because the strongest available signal is conceptually WRONG there: MeSH `Mindfulness` matches ERIC `Metacognition`, and `Asthma` matches `Diseases`, both by Use-For synonym. The fixtures pin that neither is ever rated `strong`. |
| `variant-parity.json` | pool → rung strings + skip list | **Behavior.** Rungs are generated by the real query builder, so the fixtures also pin *which rungs are impossible and why* — a rung omitted silently makes an incomplete ladder read as a complete comparison. |
| `drift-parity.json` | real NLM history notes → clauses + verdicts | **Behavior.** Every note is copied from the live SPARQL endpoint, because the format is far less regular than documentation implies: two-digit years, `for A use B` forms, multi-clause notes, and notes whose leading year contradicts `dateIntroduced`. A test also pins that we never query the phantom `dateCreated`/`previousIndexing` predicates — that failure is silent. |
| `export-parity.json` | records → **byte-exact** expected file | **Behavior**, and the bytes matter: Covidence and EndNote reject RIS without CRLF and without two spaces before each tag's dash. A fixture also exports a website-shaped record (no `src`, no `url`) so neither repo may assume fields our PubMed parser omits. |
| `receipt-parity.json` | pinned fingerprints + diff expectations | **Behavior**, and the fingerprints are a *published interface*: a receipt cited in a methods section must still match months later, so changing the digest is a breaking change and these values make that visible. The known-answer cases (empty, `a`, `b`) are the documented FNV-1a values, so they verify the algorithm rather than ratifying the code. |
| `hedge-parity.json` | input → expected string | **Behavior**, with the catalogue itself in `shared-surface.json`. The load-bearing case is that the query is parenthesised before a filter is AND'd: a hedge is a chain of ORs, so an unwrapped query silently rebinds the operators. Every string was executed against the live API on 2026-08-01. |
| `lint-parity.json` | input → expected finding list | **Behavior.** Compared EXACTLY, so a rule firing where the fixture says it shouldn't is a failure — a false positive in a peer-review audit costs the user credibility. The first case asserts *no* findings on a well-formed query. The rule catalogue itself is data, pinned in `shared-surface.json`. |
| `term-yield-parity.json` | protocol → expected object | **Behavior.** Pure analysis, so the fixtures are exact objects — *including the wording of the balance note*, which reaches the user in a citable report. A test also asserts that wording stays non-prescriptive. |
| `protocol-parity.json` | input → expected object | **Behavior.** `buildSearchProtocol` is the seam every report reads, so the fixtures pin its decisions (absent-vs-empty selection maps, per-source `latestTotal`, seed-record dedup order) rather than letting either implementation define them. Compared as canonically-serialized JSON: key order may differ, array order may not. |

`shared-surface.json`, `parser-expected.json` and `vocab-expected.json` are **generated** by `npm run snapshot`. Their guard tests fail with "stale"
if the code changes without regenerating — that failure, plus the website's matching
failure, is the drift signal.

**Workflow when changing shared behavior:** add/update the fixture case first, run
`npm run snapshot` if it's a generated one, then make both repos pass. Behavior genuinely
unique to this app belongs in `unit/query-internals.test.ts` instead, so the website isn't
held to it.

### Known, accepted divergences

- This app's PubMed articles set `src`, `eric` and `url`; the website's omit them (PubMed
  is its implicit default and its render layer compensates). The parser parity check
  compares the fields carrying parsed content and *reports* the shape difference.
- The MeSH vocabulary fetchers were the last big un-checked shared surface; `vocab-inputs.json`
  closed that on 2026-07-29. `ncbiFetch`'s retry policy was aligned on 2026-07-31 (both repos
  now retry a REJECTED fetch as well as a readable 429) but is still asserted separately in
  each repo rather than from a shared fixture — the failure mode differs by runtime.
- Recall validation shares only `idClause`/`restrictToIds` (fixtures under `idClauseCases`).
  The orchestration around them is per-surface by design, like `pubmedSearch`'s already is.
- Not parity-checked on purpose: `pubmedSearch`'s orchestration. The website's takes
  `sort`/`dateFilter` and does reverse-pagination; this app's doesn't. The shared part is
  `efetchXml`'s parsing, not the flow around it.

## Why integration tests run in-process

`helpers/harness.ts` wires a real `Client` to `createServer()` over `InMemoryTransport`
rather than spawning `dist/main.js --stdio`. That means: no build step needed, no child
process to leak, and — critically — `globalThis.fetch` stubs installed by a test actually
apply to the server's adapters.

That last point is what makes the 429 regressions testable at all. `helpers/mock-fetch.ts`
can return a 429 on demand, so the suite can assert that a rate-limited `efetch` reports
`efetch HTTP 429` (not the old cryptic `missing root element`) and that the single retry
fires. Neither is reliably reproducible against live NCBI.

Tests set `REVIEWSEED_RATE_LIMIT_MS=0` so the adapters' ~350ms pacing doesn't add real
seconds to an offline run.

## Mocked vs. live — why both

Mocked tests can't catch **upstream drift**, and this project has already been burned by it:
ERIC moved from `api.eric.ed.gov` to `api.ies.ed.gov` with a breaking schema change
(`descriptor` → `subject`). `live/smoke.test.ts` asserts loosely on shape and plausibility,
not exact counts. An occasional red run there may just be a 429; a persistent one means an
API changed.

It also pins the verified truncation asymmetry (PubMed/ERIC expand a trailing `*`,
ClinicalTrials.gov treats it literally) — if that ever flips, `reviewseed_search`'s tool
description needs updating.

## Known gap

No UI tests. `src/mcp-app.tsx` needs a host bridge to function — `callServerTool` and
`openLink` go over postMessage to a host that doesn't exist in a bare browser, so testing it
means building a fake host harness. Deferred deliberately: high cost, and it's the layer
*least* shared with the website. The logic the UI depends on (`server/query.ts`) is fully
covered above.

One consequence worth naming: the UI's **term-provenance and search-log capture** (the
`recordProv` / `setSearchLog` call sites in `src/mcp-app.tsx`) is therefore unverified here.
`buildSearchProtocol` itself is parity-checked, and the website's equivalent capture sites
are covered end-to-end by its `verify-protocol.mjs` — but if an add site in this app's UI
stops recording provenance, nothing goes red.
