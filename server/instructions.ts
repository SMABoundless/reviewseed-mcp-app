// What every client reads on connecting. Kept short, as it costs context in
// every conversation; the detail is in each tool's description.

import { SNOWBALL_MAX_SEEDS } from "./snowball-run.js";

export const INSTRUCTIONS = `ReviewSeed helps build search strategies for systematic and scoping reviews. It searches three sources, named in \`source\`: pubmed, trials (ClinicalTrials.gov) and eric. The usual path: find a few relevant records, pool their headings and keywords, assemble a query from that pool, test it, then record it. Requests to the sources are paced, so prefer one call to many.
Find records: reviewseed_search; reviewseed_advanced_search for field-by-field rows; reviewseed_author_search; reviewseed_lookup for pasted PMIDs, DOIs, ERIC or NCT numbers and titles. reviewseed_snowball chases citations both ways from up to ${SNOWBALL_MAX_SEEDS} PubMed records. reviewseed_open shows the interactive panel.
Vocabulary: reviewseed_vocab_search finds MeSH headings or ERIC descriptors by name or synonym; reviewseed_vocab_details gives synonyms and broader and narrower terms. reviewseed_crosswalk suggests ERIC descriptors for MeSH headings: candidates, not a mapping. reviewseed_terminology_drift says which years a MeSH heading can reach.
Build and test a query: reviewseed_assemble_query writes the string in the source's own syntax from a term pool. reviewseed_hedges attaches published filters. reviewseed_lint_query audits a string, reviewseed_validate_recall checks that it finds the seed records, reviewseed_compare_queries counts variants side by side, and reviewseed_evidence_map counts concept pairs. reviewseed_translate_query rewrites the pool for Ovid, Embase, Scopus, Web of Science, EBSCO, ProQuest and Cochrane; those strings are untested.
Record it: reviewseed_protocol builds the PRISMA-S record of a strategy, reviewseed_receipt fingerprints one or compares two runs, and reviewseed_export_records writes RIS, BibTeX or CSV.
Say so when a record is flagged as retracted, and pass on the caveats a tool returns.`;
