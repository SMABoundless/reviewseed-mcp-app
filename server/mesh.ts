import { meshHistoryQuery } from "./drift.js";
import type { VocabDetails, VocabRow } from "./types.js";
import { fetchUpstream, timeoutMs, unreadable, UpstreamError, UpstreamTimeoutError, type Reply } from "./upstream.js";

const MESH_LOOKUP = "https://id.nlm.nih.gov/mesh/lookup/descriptor";
const MESH_SPARQL = "https://id.nlm.nih.gov/mesh/sparql";

// SHARED with the website (index.html defines the same two values, and
// tests/fixtures/shared-surface.json pins them so they can't drift).
//
// On 2026-07-29 id.nlm.nih.gov degraded badly: time-to-first-byte on
// /lookup/descriptor?match=contains measured 11.4-17.5s against ~0.18s
// normal, while NCBI E-utilities and ERIC stayed sub-second and NLM's own
// non-query paths stayed fast. Both surfaces sat on an indefinite "Looking
// up…" with no way for a user to tell a slow vocabulary service from a broken
// app. Past this threshold, say which service is slow.
export const SLOW_LOOKUP_MS = 4000;
export const SLOW_LOOKUP_NOTICE = "NLM's MeSH service is responding slowly — this is upstream, not ReviewSeed.";

// A request to NLM that never answers used to hang the tool until the HOST gave
// up (observed 2026-11-10: a vocab_details call sat for four minutes before
// Claude Desktop timed it out). Every NLM request now has its own deadline, set
// well above the worst latency measured during the July degradation, and a
// missed deadline is reported as what it is.
//
// Every failure must PROPAGATE from a lookup whose empty answer means something:
// NLM answers a name it does not know with a 200 and an empty list, so an
// unanswered request reported as empty would read as "no such heading". Only
// the extras (hierarchy, scope note) go missing quietly, and even those not
// after a timeout.
export class MeshTimeoutError extends UpstreamError {
  name = "MeshTimeoutError";
  constructor(ms: number) {
    super(`NLM's MeSH service did not respond within ${Math.round(ms / 1000)} seconds. This is upstream, not ReviewSeed, ` +
      "and it says nothing about whether the heading exists. Try again in a moment.");
  }
}
const rethrowTimeout = (e: unknown): void => { if (e instanceof MeshTimeoutError) throw e; };
const NLM = "NLM's MeSH service";
/** An answer from NLM. Throws when there is none, an error status included. */
async function nlmFetch(url: string): Promise<Reply> {
  const ms = timeoutMs("REVIEWSEED_MESH_TIMEOUT_MS");
  let r: Reply;
  try {
    r = await fetchUpstream(NLM, url, ms);
  } catch (e) {
    if (e instanceof UpstreamTimeoutError) throw new MeshTimeoutError(ms);
    throw e;
  }
  if (!r.ok) {
    throw new UpstreamError(`${NLM} is having trouble (HTTP ${r.status}). That says nothing about whether the heading exists; try again shortly.`);
  }
  return r;
}

interface NlmLabel { resource: string; label: string }
/** A list from one of NLM's lookup endpoints. Nothing matching is an empty list. */
async function nlmLabels(url: string): Promise<NlmLabel[]> {
  const j: unknown = await (await nlmFetch(url)).json();
  if (!Array.isArray(j)) throw unreadable(NLM);
  return j as NlmLabel[];
}

// True when `started` is far enough in the past that the caller should tell the
// user which service they're waiting on. Time is passed in, not read here, so
// both repos can agree on the rule without either reading its own clock.
export function isSlowLookup(started: number, now: number): boolean {
  return now - started >= SLOW_LOOKUP_MS;
}

interface SparqlResult { results?: { bindings?: Record<string, { value: string }>[] } }
async function sparqlOrThrow(query: string): Promise<SparqlResult> {
  return (await nlmFetch(`${MESH_SPARQL}?format=JSON&inference=false&query=${encodeURIComponent(query)}`)).json();
}
/** For the extras: null when NLM gave no answer, except that a timeout is still thrown. */
async function sparql(query: string): Promise<SparqlResult | null> {
  try { return await sparqlOrThrow(query); } catch (e) { rethrowTimeout(e); return null; }
}

async function meshHierarchy(id: string): Promise<{ bt: string[]; nt: string[] }> {
  const q = `PREFIX meshv: <http://id.nlm.nih.gov/mesh/vocab#> PREFIX mesh: <http://id.nlm.nih.gov/mesh/> PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#> SELECT ?dir ?label WHERE { { mesh:${id} meshv:broaderDescriptor ?d . BIND("b" AS ?dir) } UNION { ?d meshv:broaderDescriptor mesh:${id} . BIND("n" AS ?dir) } ?d rdfs:label ?label . } ORDER BY ?label`;
  const j = await sparql(q);
  const bt: string[] = [], nt: string[] = [];
  (j?.results?.bindings ?? []).forEach((x: any) => (x.dir.value === "b" ? bt : nt).push(x.label.value));
  return { bt, nt };
}

// Scope note (definition) for a descriptor id.
async function meshScopeNote(id: string): Promise<string> {
  const q = `PREFIX meshv: <http://id.nlm.nih.gov/mesh/vocab#> PREFIX mesh: <http://id.nlm.nih.gov/mesh/> SELECT ?note WHERE { mesh:${id} meshv:preferredConcept ?c . ?c meshv:scopeNote ?note }`;
  const j = await sparql(q);
  return (j?.results?.bindings?.[0] as any)?.note?.value ?? "";
}

/**
 * The descriptor id for an exact heading label, or null when NLM has no heading
 * by that name. Exact match first, then a case-insensitive pass over "contains"
 * results, because the exact endpoint is case-sensitive. Throws when NLM does
 * not answer.
 */
export async function meshDescriptorId(label: string): Promise<string | null> {
  const clean = label.trim();
  if (!clean) return null;
  let j = await nlmLabels(`${MESH_LOOKUP}?label=${encodeURIComponent(clean)}&match=exact&limit=1`);
  if (!j.length) {
    j = (await nlmLabels(`${MESH_LOOKUP}?label=${encodeURIComponent(clean)}&match=contains&limit=10`))
      .filter(d => d.label.toLowerCase() === clean.toLowerCase());
  }
  return j[0]?.resource?.split("/").pop() ?? null;
}

async function meshEntryTerms(label: string): Promise<{ terms: string[]; bt: string[]; nt: string[] } | null> {
  const clean = label.trim();
  const id = await meshDescriptorId(clean);
  if (!id) return null;
  const [dr, hier] = await Promise.all([
    nlmFetch(`https://id.nlm.nih.gov/mesh/lookup/details?descriptor=${encodeURIComponent(id)}`),
    meshHierarchy(id),
  ]);
  const det = await dr.json() as { terms?: Array<{ label: string }> };
  const seen = new Set([clean.toLowerCase()]);
  const terms = (det.terms ?? [])
    .map(t => t.label.trim())
    .filter(t => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()));
  return { terms, bt: hier.bt, nt: hier.nt };
}

// The plain descriptor lookup only matches heading LABELS — "heart attack"
// finds nothing. So also search the entry-term vocabulary via /lookup/term
// (which knows "Heart Attack") and resolve those term URIs back to
// descriptors in one batched SPARQL VALUES query. Rows carry `via` = the
// synonym that matched, giving the print-thesaurus cross-reference. Canonical
// (label) matches rank first.
//
// The three requests are independent, so rows found by one are returned even
// when another failed. With no rows, a failure is thrown: an empty list has to
// mean that NLM has nothing by that name.
export async function meshVocabSearch(q: string): Promise<VocabRow[]> {
  const clean = q.trim();
  if (clean.length < 2) return [];
  const enc = encodeURIComponent(clean);
  let failure: unknown;
  const orNothing = <T>(empty: T) => (e: unknown): T => { rethrowTimeout(e); failure ??= e; return empty; };
  const [descR, termR] = await Promise.all([
    nlmLabels(`${MESH_LOOKUP}?label=${enc}&match=contains&limit=25`).catch(orNothing<NlmLabel[]>([])),
    nlmLabels(`https://id.nlm.nih.gov/mesh/lookup/term?label=${enc}&match=contains&limit=40`).catch(orNothing<NlmLabel[]>([])),
  ]);

  const rows: VocabRow[] = [];
  const byId = new Map<string, VocabRow>();
  descR.forEach(d => {
    const id = (d.resource || "").split("/").pop();
    if (id && !byId.has(id)) { const row: VocabRow = { id, label: d.label, via: null }; byId.set(id, row); rows.push(row); }
  });

  const termUris = [...new Set(termR.map(t => (t.resource || "").split("/").pop()).filter((x): x is string => !!x))].slice(0, 30);
  const termLabel: Record<string, string> = {};
  termR.forEach(t => { const id = (t.resource || "").split("/").pop(); if (id) termLabel[id] = t.label; });

  if (termUris.length) {
    const q2 = `PREFIX meshv: <http://id.nlm.nih.gov/mesh/vocab#> PREFIX mesh: <http://id.nlm.nih.gov/mesh/> PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#> SELECT ?t ?d ?dl WHERE { VALUES ?t { ${termUris.map(u => "mesh:" + u).join(" ")} } ?c meshv:term ?t . ?d ?p ?c . ?d a meshv:TopicalDescriptor ; rdfs:label ?dl . }`;
    const sj = await sparqlOrThrow(q2).catch(orNothing<SparqlResult>({}));
    (sj?.results?.bindings ?? []).forEach((b: any) => {
      const id = b.d.value.split("/").pop();
      const label = b.dl.value;
      const via = termLabel[b.t.value.split("/").pop()];
      if (id && !byId.has(id)) {
        const row: VocabRow = { id, label, via: (via && via.toLowerCase() !== label.toLowerCase()) ? via : null };
        byId.set(id, row); rows.push(row);
      }
    });
  }
  if (!rows.length && failure) throw failure;
  return rows.slice(0, 25);
}

export async function meshVocabDetails(label: string, id?: string): Promise<VocabDetails> {
  const [entry, scopeNote] = await Promise.all([
    meshEntryTerms(label),
    id ? meshScopeNote(id) : Promise.resolve(""),
  ]);
  return entry
    ? { terms: entry.terms, bt: entry.bt, nt: entry.nt, scopeNote }
    : { terms: [], bt: [], nt: [], scopeNote };
}

/**
 * When NLM introduced a heading, and its history note. Feeds the terminology-drift
 * assessment (§3.9). Nulls mean NLM records no history, a reportable unknown;
 * when NLM does not answer, this throws.
 */
export async function meshHistory(id: string): Promise<{ dateIntroduced: string | null; historyNote: string | null }> {
  const j = await sparqlOrThrow(meshHistoryQuery(id));
  const b = (j?.results?.bindings ?? [])[0] as Record<string, { value: string }> | undefined;
  return {
    dateIntroduced: b?.intro?.value ?? null,
    historyNote: b?.hist?.value ?? null,
  };
}
