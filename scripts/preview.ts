// Makes pages that show the built panel with made-up data, for looking at it
// in a browser without a host or a network connection.
//
//   npm run build && npm run preview
//   open dist/preview/search.html      (add #open for panels that start open,
//                                       #save for a host that accepts downloads,
//                                       or #open-save for both)
//   open dist/preview/all.html         (every state stacked, as in a chat)
//
// ReviewSeed has one panel, so each page is a state of it: the tool call that
// opened it and what that call returned. Each page embeds the built panel in a
// frame and plays the host's part of the MCP Apps handshake: it answers the
// panel's hello, says which tool call made it, then hands over the result.
//
// The panel also calls the server itself (searching, paging, vocabulary
// lookups, the advanced builder). Those calls are answered from the made-up
// data below, so the panel can be clicked through: every search returns the
// same records, and the advanced builder's string is a stand-in, not the
// source's real syntax. Opening a link is refused, as there is no host. Saving
// an exported file is refused too, which shows the copy-the-text fallback;
// with #save the stand-in host says it saved the file, and saves nothing.
//
// This checks layout, colour and the folded line only. The sandbox, links,
// the clipboard and frame resizing have to be tested in a real host.
//
// The script fails, so CI fails, when a tool that renders the panel has no
// page here, or when the panel mentions a tool the stand-in host cannot answer.
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "../server.js";
import { ERIC_ADV_FIELDS } from "../server/eric.js";
import type { LookupResult } from "../server/lookup.js";
import type { SnowballResult } from "../server/snowball-run.js";
import { laterVersion, OPENALEX_REFERENCE } from "../server/snowball.js";
import { fullTextCautions, fullTextMethods, fullTextSummary, type FullTextFacts } from "../server/full-text.js";
import { jatsPassages, passagesNote } from "../server/passages.js";
import { PUBMED_FIELDS } from "../server/pubmed.js";
import { PMC_COVERAGE_NOTE, PMC_FIELDS } from "../server/pmc-syntax.js";
import { CT_ADV_FIELDS } from "../server/trials.js";
import type { AdvField, Article, SearchResult, Source, VocabDetails, VocabRow } from "../server/types.js";

const ROOT = join(import.meta.dirname, "..");
const PANEL = join(ROOT, "dist", "mcp-app.html");
const UI_SOURCE = join(ROOT, "src", "mcp-app.tsx");
const OUT = join(ROOT, "dist", "preview");

// ---------- Made-up data ----------

const blank: Omit<Article, "src" | "pmid" | "title"> = {
  doi: "", authors: [], year: "", journal: "", keywords: [], mesh: [], eric: [], abstract: "", pubtypes: [], url: "",
};

const pubmedArticles: Article[] = [
  "Mindfulness training and burnout among hospital clinicians: a randomised trial",
  "Burnout, sleep and resilience in early-career physicians",
  "A brief online mindfulness course for nurses: feasibility and acceptability",
  "Organisational interventions for clinician burnout: a systematic review",
  "Compassion fatigue in intensive care staff during a period of high demand",
  "Peer support and psychological safety on medical wards",
  "Measuring burnout: agreement between two short questionnaires",
  "Workload, autonomy and intention to leave among primary care staff",
  "Mindfulness-based stress reduction for residents: twelve-month follow-up",
  "A very long made-up title that runs well past one line, to show how a record card wraps when the title of the article is unusually wordy and detailed",
].map((title, i): Article => ({
  ...blank, src: "pubmed", pmid: String(30567700 + i), doi: `10.5555/preview.${i}`, title,
  authors: i % 3 === 0 ? ["Example A", "Sample B", "Placeholder Study Group", "Fourth D", "Fifth E"] : ["Dana Madeup", "Eli Invented"],
  year: String(2025 - (i % 4)), journal: "Journal of Made-up Data",
  keywords: i % 2 === 0 ? ["burnout", "mindfulness", "clinicians"] : ["resilience", "workload"],
  mesh: i % 2 === 0 ? ["Burnout, Professional", "Mindfulness", "Health Personnel"] : ["Resilience, Psychological", "Workload"],
  // One retracted paper and the notice retracting it, to show the badges
  pubtypes: i === 1 ? ["Journal Article", "Retracted Publication"] : i === 5 ? ["Retraction of Publication"] : ["Journal Article"],
  url: `https://pubmed.ncbi.nlm.nih.gov/${30567700 + i}/`,
}));

const ericArticles: Article[] = [
  "Small-group reading intervention in the early grades",
  "Phonics instruction and reading comprehension: a classroom study",
  "Teacher coaching for literacy instruction in rural schools",
  "Vocabulary growth across the elementary years",
].map((title, i): Article => ({
  ...blank, src: "eric", pmid: `EJ${1234560 + i}`, title, authors: ["Fay Fictional", "Gus Sample"],
  year: String(2024 - i), journal: "Made-up Journal of Education", keywords: [],
  eric: ["Reading Instruction", "Elementary School Students", "Intervention", "Reading Comprehension"].slice(0, 2 + (i % 3)),
  url: `https://eric.ed.gov/?id=EJ${1234560 + i}`, peerReviewed: i !== 2,
}));

const trialArticles: Article[] = [
  "Inhaled Corticosteroid Dosing in Adults With Moderate Asthma",
  "A Digital Inhaler Reminder for Adolescents With Asthma",
  "Step-Down Therapy After Twelve Months of Asthma Control",
].map((title, i): Article => ({
  ...blank, src: "trials", pmid: `NCT0123456${i}`, title, authors: ["Made-up University Hospital"],
  year: String(2023 + i), journal: "ClinicalTrials.gov", keywords: ["asthma control"],
  mesh: ["Asthma", "Adrenal Cortex Hormones"], url: `https://clinicaltrials.gov/study/NCT0123456${i}`,
  ctStatus: ["Completed", "Recruiting", "Not yet recruiting"][i], hasResults: i === 0,
}));

// PubMed Central: the same made-up records under PMCIDs, the last one with no
// PubMed record, so the card shows both kinds.
const pmcArticles: Article[] = pubmedArticles.slice(0, 4).map((a, i): Article => ({
  ...a, src: "pmc", pmid: `PMC1387538${i}`, url: `https://pmc.ncbi.nlm.nih.gov/articles/PMC1387538${i}/`,
  ...(i < 3 ? { pubmedId: a.pmid } : { mesh: [], pubtypes: [] }),
}));

const SEARCH: Record<Source, SearchResult> = {
  pubmed: { articles: pubmedArticles, total: 1204 },
  pmc: { articles: pmcArticles, total: 265 },
  eric: { articles: ericArticles, total: 4 },
  trials: { articles: trialArticles, total: 37, nextPageToken: "preview" },
};

const NOTHING: SearchResult = { articles: [], total: 0 };

const lookupOf = (source: Source, label: string): LookupResult => ({
  articles: SEARCH[source].articles.slice(0, 3),
  unmatched: [
    { text: "99999999", reason: "not-found", message: `${label} has no record for 99999999.` },
    { text: "Placeholder A. An article nobody wrote. 2019.", reason: "unrecognised", message: "No identifier was recognised, and the title matched nothing." },
  ],
});
const LOOKUP: Record<Source, LookupResult> = {
  pubmed: lookupOf("pubmed", "PubMed"),
  pmc: lookupOf("pmc", "PubMed Central"),
  eric: lookupOf("eric", "ERIC"),
  trials: lookupOf("trials", "ClinicalTrials.gov"),
};

// A snowballing from the first three made-up records: one seed OpenAlex does
// not hold, one cut at the cap, and the retracted record among the candidates.
const snowballed = pubmedArticles.slice(1, 6);
const SNOWBALL: SnowballResult = {
  articles: snowballed,
  total: 312,
  snowball: {
    direction: "both", citationsPerSeed: 1000, citingOrder: "most_cited", minSeeds: 1,
    seeds: [
      { n: 1, pmid: "30567700", found: true, title: pubmedArticles[0].title, year: 2025, references: 41, referencesInPubmed: 36, citing: 1840, cut: true },
      { n: 2, pmid: "30567706", found: true, title: "A made-up second seed", year: 2019, references: 28, referencesInPubmed: 25, citing: 96, cut: false },
      { n: 3, pmid: "99999999", found: false, title: "", year: null, references: null, referencesInPubmed: null, citing: null, cut: false },
    ],
    seedsNotFound: ["99999999"],
    candidates: 312, kept: 312, shown: snowballed.length,
    bySeeds: [{ seeds: 2, records: 14 }, { seeds: 1, records: 298 }],
    links: Object.fromEntries(snowballed.map((a, i) => [a.pmid, {
      seeds: i < 2 ? 2 : 1, citations: 900 - i * 150,
      text: ["cited by seeds 1 and 2", "cited by seed 1; cites seed 2", "cites seed 1", "cited by seed 2", "cites seed 2"][i],
      // One record dated after the seed that cites it, to show the note
      ...(i === 3 ? { laterThanSeeds: [2], note: laterVersion([{ seed: 2, kind: "cited_by_seed" }], a.year, [2025, 2019, null])?.note } : {}),
    }])),
    citedNotInPubmed: 8,
    notReturnedByPubmed: 1,
    notes: [],
    summary: "Snowballing from 2 seeds (1 more could not be found in OpenAlex) found 312 records in PubMed.",
    reference: OPENALEX_REFERENCE,
    methods: "Citation searching was carried out on 13 December 2026 using citation data from OpenAlex (https://openalex.org), starting from 2 PubMed records. OpenAlex had no record for 1 further seed. Backward: the works in each seed's reference list, as OpenAlex records it (58 records; 8 further cited works have no PubMed record). Forward: the works OpenAlex lists as citing each seed (261 records; for 1 seed with more than 1,000 such works, only the 1,000 most cited were taken). Only works with a PubMed record were taken. Retracted and withdrawn records were not left out. After repeats and the seeds themselves were removed, 312 records remained.",
  },
};

// What full text adds to a made-up search: the PubMed Central records listed
// above, with the counts of the semaglutide and gallstones example.
const FULL_TEXT_FACTS: FullTextFacts = {
  date: "2026-12-19", keywords: 2, fullText: ["gallstones", "cholelithiasis"],
  pmcTotal: 265, pubmedTotal: 41, overlap: 28, added: 237, addedInPubmed: 235, notInPubmed: 2, unlinked: 0,
  snippets: { pubmed: 0, pmc: 0 },
};
const PMC_QUERY = '"semaglutide"[tiab] AND ("gallstones"[body] OR "cholelithiasis"[body])';
const FULL_TEXT = {
  summary: fullTextSummary(FULL_TEXT_FACTS),
  cautions: fullTextCautions(FULL_TEXT_FACTS),
  methods: fullTextMethods(FULL_TEXT_FACTS),
  pmcQuery: PMC_QUERY,
  pubmedQuery: '"semaglutide"[tiab] AND ("gallstones"[tiab] OR "cholelithiasis"[tiab])',
  keywordsInFullText: "as-set", fullTextKeywords: FULL_TEXT_FACTS.fullText,
  pmcTotal: 265, pubmedTotal: 41, overlap: 28, added: 237, addedInPubmed: 235, notInPubmed: 2,
  listed: "added", total: 237, page: 1, pageSize: 10,
  articles: pmcArticles,
  coverageNote: PMC_COVERAGE_NOTE,
};
const FULL_TEXT_ARGS = {
  pool: { keywords: ["semaglutide", "gallstones", "cholelithiasis"], mesh: [], eric: [], queries: [], ericQueries: [], ctQueries: [], pmcQueries: [] },
  kwFields: { gallstones: "body", cholelithiasis: "body" },
  booleanOpts: { kwOp: "OR", vocabOp: "OR", joinOp: "AND" },
};

// Where "gallstones" matched in a made-up open article, run through the
// shared passage finder so the preview shows what the tool would give
const PASSAGE_XML = `<article><front><article-meta><title-group><article-title>Semaglutide and the gallbladder</article-title></title-group>
<kwd-group><kwd>GLP-1 receptor agonists</kwd><kwd>Gallstones</kwd></kwd-group></article-meta></front><body>
<sec><title>Results</title><p>Over 68 weeks, ${"weight fell steadily in the treated group while appetite and food intake were recorded at every visit; ".repeat(2)}gallstones were reported in 2.6% of participants on semaglutide and 1.2% on placebo, most within the first year.</p>
<p>Two further participants had gallstones found on imaging.</p></sec>
<sec><title>Adverse events</title><p>Acute cholecystitis followed gallstones in one case.</p></sec></body></article>`;
const PASSAGES = (() => {
  const f = jatsPassages(PASSAGE_XML, ["gallstones"]);
  return { pmcid: "PMC1", url: "https://pmc.ncbi.nlm.nih.gov/articles/PMC1/", ...f, note: passagesNote(f) };
})();

const FIELDS: Record<Source, AdvField[]> = { pubmed: PUBMED_FIELDS, pmc: PMC_FIELDS, eric: ERIC_ADV_FIELDS, trials: CT_ADV_FIELDS };

const VOCAB_ROWS: Record<"mesh" | "eric", VocabRow[]> = {
  mesh: [
    { id: "D009203", label: "Myocardial Infarction", via: "Heart Attack" },
    { id: "D000072657", label: "ST Elevation Myocardial Infarction" },
    { id: "D056988", label: "Anterior Wall Myocardial Infarction" },
  ],
  eric: [
    { label: "Reading Instruction" },
    { label: "Reading Comprehension", via: "Reading Understanding" },
    { label: "Remedial Reading" },
  ],
};

const VOCAB_DETAILS: Record<"mesh" | "eric", VocabDetails> = {
  mesh: {
    scopeNote: "A made-up scope note, long enough to wrap: necrosis of heart muscle caused by an obstruction of the blood supply.",
    terms: ["Heart Attack", "Myocardial Infarct", "Cardiovascular Stroke"],
    bt: ["Myocardial Ischemia"],
    nt: ["Anterior Wall Myocardial Infarction", "Inferior Wall Myocardial Infarction", "Shock, Cardiogenic"],
  },
  eric: {
    scopeNote: "",
    terms: ["Reading Teaching", "Teaching of Reading"],
    bt: ["Instruction"],
    nt: ["Basal Reading", "Content Area Reading", "Remedial Reading"],
  },
};

// What the stand-in host answers when the panel calls a tool itself. Each
// entry is keyed by the call's source or vocab; the host script below picks.
const ANSWERS = {
  reviewseed_search: SEARCH,
  reviewseed_author_search: SEARCH,
  reviewseed_lookup: LOOKUP,
  // Snowballing returns PubMed records whatever list the seeds came from
  reviewseed_snowball: { pubmed: SNOWBALL },
  // Every page of the comparison returns the same made-up records
  reviewseed_full_text_adds: { pmc: FULL_TEXT },
  // One made-up article answers for every record
  reviewseed_pmc_passages: { any: PASSAGES },
  reviewseed_advanced_search: FIELDS,
  reviewseed_vocab_search: { mesh: { rows: VOCAB_ROWS.mesh }, eric: { rows: VOCAB_ROWS.eric } },
  reviewseed_vocab_details: VOCAB_DETAILS,
};

// ---------- The pages: one state of the panel each ----------

interface Page {
  /** The tool call that opened the panel */
  tool: string;
  args: Record<string, unknown>;
  /** What that call returned; null for reviewseed_open, whose result the panel ignores */
  result: unknown;
}

const PAGES: Record<string, Page> = {
  open: { tool: "reviewseed_open", args: {}, result: null },
  "open-with-query": { tool: "reviewseed_open", args: { source: "eric", query: "reading intervention elementary" }, result: null },
  search: { tool: "reviewseed_search", args: { source: "pubmed", query: "burnout clinicians mindfulness" }, result: SEARCH.pubmed },
  "search-eric": { tool: "reviewseed_search", args: { source: "eric", query: "reading intervention elementary" }, result: SEARCH.eric },
  "search-pmc": { tool: "reviewseed_search", args: { source: "pmc", query: '"semaglutide"[tiab] AND "gallstones"[body]' }, result: SEARCH.pmc },
  "search-trials": { tool: "reviewseed_search", args: { source: "trials", query: "asthma inhaled corticosteroid", page: 2 }, result: SEARCH.trials },
  "search-empty": { tool: "reviewseed_search", args: { source: "pubmed", query: "zzzz nothing matches this" }, result: NOTHING },
  "search-failed": { tool: "reviewseed_search", args: { source: "pubmed", query: "burnout" }, result: { error: "PubMed search failed: 429 Too Many Requests" } },
  lookup: { tool: "reviewseed_lookup", args: { source: "pubmed", text: "30567700\n30567701\n30567702\n99999999\nPlaceholder A. An article nobody wrote. 2019." }, result: LOOKUP.pubmed },
  snowball: { tool: "reviewseed_snowball", args: { pmids: ["30567700", "30567706", "99999999"] }, result: SNOWBALL },
  "full-text-adds": { tool: "reviewseed_full_text_adds", args: FULL_TEXT_ARGS, result: FULL_TEXT },
  "advanced-search": {
    tool: "reviewseed_advanced_search",
    args: { source: "pubmed", rows: [{ field: "ti", value: "burnout" }, { field: "pt", value: "Randomized Controlled Trial", op: "AND" }] },
    result: { query: "burnout[ti] AND Randomized Controlled Trial[pt]", ...SEARCH.pubmed, total: 86 },
  },
};

// ---------- Checks ----------

/** The tools that render the panel, asked of the real server so the list cannot go stale. */
async function panelTools(): Promise<string[]> {
  const server = createServer();
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "reviewseed-preview", version: "1.0.0" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  try {
    const { tools } = await client.listTools();
    return tools
      .filter((t) => Boolean((t._meta as { ui?: { resourceUri?: string } } | undefined)?.ui?.resourceUri))
      .map((t) => t.name);
  } finally {
    await client.close();
    await server.close();
  }
}

async function check(): Promise<void> {
  const problems: string[] = [];
  const paged = new Set(Object.values(PAGES).map((p) => p.tool));
  const renders = await panelTools();
  for (const tool of renders) {
    if (!paged.has(tool)) problems.push(`${tool} renders the panel but has no preview page. Add one to PAGES.`);
  }
  for (const tool of paged) {
    if (!renders.includes(tool)) problems.push(`A preview page is for ${tool}, which does not render the panel.`);
  }
  // Every tool the panel names is either one that opens it or one it calls itself
  const named = new Set(readFileSync(UI_SOURCE, "utf8").match(/"reviewseed_\w+"/g)?.map((s) => s.slice(1, -1)) ?? []);
  for (const tool of named) {
    if (!(tool in ANSWERS) && !renders.includes(tool)) {
      problems.push(`The panel uses ${tool}, which the stand-in host cannot answer. Add it to ANSWERS and to the host script.`);
    }
  }
  if (problems.length) throw new Error(`Preview data is out of date:\n  ${problems.join("\n  ")}`);
}

// ---------- Writing the pages ----------

const json = (value: unknown): string => JSON.stringify(value).replace(/</g, "\\u003c");

// Plays the host for every frame on the page. The page's address can end in
// #open (panels that start open, as REVIEWSEED_VIEWS_START=open makes them),
// #save (downloads are accepted), or #open-save.
const HOST_SCRIPT = `
  const flags = location.hash.slice(1).split("-");
  const startOpen = flags.includes("open");
  const acceptsDownloads = flags.includes("save");
  const stacked = document.body.classList.contains("stacked");
  const text = (payload) => ({ content: [{ type: "text", text: JSON.stringify(payload) }] });

  // The made-up server: what each tool the panel calls gives back
  function answer(name, args) {
    const table = ANSWERS[name];
    if (!table) return null;
    if (name === "reviewseed_advanced_search") {
      const rows = args.rows || [];
      if (!rows.length) return { fields: table[args.source] };
      // A stand-in string, not the source's real syntax
      return { query: rows.map((r, i) => (i ? (r.op || "AND") + " " : "") + r.value + "[" + r.field + "]").join(" ") };
    }
    if (name === "reviewseed_snowball") return table.pubmed;
    if (name === "reviewseed_full_text_adds") return table.pmc;
    if (name === "reviewseed_pmc_passages") return { ...table.any, pmcid: args.pmcid, url: "https://pmc.ncbi.nlm.nih.gov/articles/" + args.pmcid + "/" };
    return table[args.source || args.vocab] || null;
  }

  PAGES.forEach((page, index) => {
    const frame = document.createElement("iframe");
    frame.title = page.name;
    frame.srcdoc = startOpen ? PANEL.replace("<html", '<html data-views-start="open"') : PANEL;
    document.body.appendChild(frame);
    const send = (message) => frame.contentWindow.postMessage({ jsonrpc: "2.0", ...message }, "*");
    window.addEventListener("message", (event) => {
      const m = event.data;
      if (event.source !== frame.contentWindow || !m || m.jsonrpc !== "2.0") return;
      if (m.method === "ui/initialize") {
        send({ id: m.id, result: {
          protocolVersion: m.params.protocolVersion,
          hostInfo: { name: "preview", version: "1.0.0" },
          hostCapabilities: { serverTools: {}, openLinks: {} },
          // Which tool call made this panel: it decides folded or open
          hostContext: { toolInfo: { id: "preview-" + index, tool: { name: page.tool, inputSchema: { type: "object" } } } },
        } });
      } else if (m.method === "ui/notifications/initialized") {
        send({ method: "ui/notifications/tool-input", params: { arguments: page.args } });
        if (page.result !== null) send({ method: "ui/notifications/tool-result", params: text(page.result) });
      } else if (m.method === "ui/notifications/size-changed") {
        // As a host does: the frame is as tall as the panel says it is
        if (stacked && m.params && m.params.height) frame.style.height = m.params.height + "px";
      } else if (m.method === "tools/call") {
        const payload = answer(m.params.name, m.params.arguments || {});
        send({ id: m.id, result: payload ? text(payload) : text({ error: "This is a preview: " + m.params.name + " has no made-up answer." }) });
      } else if (m.method === "ui/download-file" && acceptsDownloads) {
        send({ id: m.id, result: {} });
      } else if (m.id !== undefined && m.method) {
        send({ id: m.id, result: { isError: true, content: [{ type: "text", text: "This is a preview: there is no host to ask." }] } });
      }
    });
  });
`;

function writePage(file: string, title: string, names: string[], stacked: boolean, panel: string): void {
  const pages = names.map((name) => ({ name, ...PAGES[name] }));
  const pageHtml = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Preview: ${title}</title>
<style>
  html, body { margin: 0; height: 100%; background: #888; }
  iframe { display: block; width: 100%; height: 100%; border: 0; }
  body.stacked { height: auto; max-width: 760px; margin: 0 auto; padding: 12px; background: #e9e6df; }
  body.stacked iframe { height: 60px; margin-bottom: 10px; border-radius: 8px; }
</style>
</head>
<body${stacked ? ' class="stacked"' : ""}>
<script>
  const PANEL = ${json(panel)};
  const ANSWERS = ${json(ANSWERS)};
  const PAGES = ${json(pages)};
${HOST_SCRIPT}
</script>
</body>
</html>
`;
  writeFileSync(join(OUT, file), pageHtml);
}

await check();
if (!existsSync(PANEL)) throw new Error("dist/mcp-app.html is missing. Run npm run build first.");
const panel = readFileSync(PANEL, "utf8");
mkdirSync(OUT, { recursive: true });
for (const name of Object.keys(PAGES)) writePage(`${name}.html`, name, [name], false, panel);
// Every state in one column, each frame as tall as its panel asks, the way a
// conversation stacks them. This is the page for checking the folded lines.
writePage("all.html", "all states", Object.keys(PAGES), true, panel);
console.log(`${Object.keys(PAGES).length} preview pages and all.html in dist/preview/`);
