// Deterministic fetch stubbing for the integration suite.
//
// Every adapter calls the bare global `fetch`, so swapping `globalThis.fetch`
// intercepts all upstream traffic without touching production code. This is
// what lets the suite assert on paths that are impossible to trigger reliably
// against live APIs — most importantly a 429, which is exactly the failure
// that produced the cryptic "missing root element" bug.

export interface MockCall { url: string; init?: RequestInit }

export interface MockRoute {
  /** Substring matched against the request URL. */
  match: string;
  status?: number;
  body?: string;
  /** Response headers, e.g. OpenAlex's x-ratelimit-remaining-usd. */
  headers?: Record<string, string>;
  /**
   * Make `fetch` REJECT rather than resolve, the way a browser does when a
   * rate-limited response carries no CORS headers — the status is then
   * unreadable, so a status-based retry can never see it.
   */
  reject?: string;
  /** Per-call bodies/statuses, consumed in order — for retry assertions. */
  sequence?: Array<{ status?: number; body?: string; reject?: string }>;
  /** Work the body out from the request, for a source that must honour what it was asked. */
  reply?: (url: string) => string;
}

export interface MockFetch {
  calls: MockCall[];
  /** Calls whose URL contains the given substring. */
  callsMatching(substr: string): MockCall[];
  restore(): void;
}

export function installMockFetch(routes: MockRoute[]): MockFetch {
  const original = globalThis.fetch;
  const calls: MockCall[] = [];
  const cursors = new Map<MockRoute, number>();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : String(input);
    calls.push({ url, init });

    const route = routes.find(r => url.includes(r.match));
    if (!route) {
      throw new Error(
        `mock-fetch: no route matched ${url}\n` +
        `  configured: ${routes.map(r => r.match).join(", ") || "(none)"}`,
      );
    }

    let status = route.status ?? 200;
    let body = route.reply?.(decodeURIComponent(url)) ?? route.body ?? "";
    let reject = route.reject;
    if (route.sequence?.length) {
      const i = cursors.get(route) ?? 0;
      const step = route.sequence[Math.min(i, route.sequence.length - 1)];
      cursors.set(route, i + 1);
      status = step.status ?? 200;
      body = step.body ?? "";
      reject = step.reject;
    }
    if (reject) throw new TypeError(reject);
    return new Response(body, { status, headers: route.headers });
  }) as typeof fetch;

  return {
    calls,
    callsMatching: (substr: string) => calls.filter(c => c.url.includes(substr)),
    restore: () => { globalThis.fetch = original; },
  };
}

// ── Canned upstream payloads ────────────────────────────────────────────────
export const esearchJson = (ids: string[], count = ids.length) =>
  JSON.stringify({ esearchresult: { idlist: ids, count: String(count) } });

export const esearchErrorJson = (msg: string) =>
  JSON.stringify({ esearchresult: { ERROR: msg } });

export const efetchXml = (articles: Array<{ pmid: string; title?: string; mesh?: string[]; keywords?: string[]; abstract?: string; authors?: string[]; year?: string }>) =>
  `<?xml version="1.0"?><PubmedArticleSet>${articles.map(a => `
    <PubmedArticle><MedlineCitation>
      <PMID>${a.pmid}</PMID>
      <Article>
        <Journal><ISOAbbreviation>J Test</ISOAbbreviation><JournalIssue><PubDate><Year>${a.year ?? "2024"}</Year></PubDate></JournalIssue></Journal>
        <ArticleTitle>${a.title ?? "Untitled"}</ArticleTitle>
        <AuthorList>${(a.authors ?? ["Doe"]).map(n => `<Author><LastName>${n}</LastName><Initials>J</Initials></Author>`).join("")}</AuthorList>
        <Abstract><AbstractText>${a.abstract ?? "Abstract text."}</AbstractText></Abstract>
        <PublicationTypeList><PublicationType>Journal Article</PublicationType></PublicationTypeList>
      </Article>
      <MeshHeadingList>${(a.mesh ?? []).map(m => `<MeshHeading><DescriptorName>${m}</DescriptorName></MeshHeading>`).join("")}</MeshHeadingList>
      <KeywordList>${(a.keywords ?? []).map(k => `<Keyword>${k}</Keyword>`).join("")}</KeywordList>
    </MedlineCitation></PubmedArticle>`).join("")}</PubmedArticleSet>`;

// A whole book as PubMed serves it: <PubmedBookArticle>, a sibling of
// <PubmedArticle> in the same set, with its title in <BookTitle>.
// With `chapter`, a chapter of that book: its own <ArticleTitle> and authors.
export const efetchBookXml = (b: { pmid: string; title?: string; chapter?: string }) =>
  `<PubmedBookArticle><BookDocument>
      <PMID Version="1">${b.pmid}</PMID>
      <Book>
        <Publisher><PublisherName>Test Press</PublisherName></Publisher>
        <BookTitle>${b.title ?? "A Book"}</BookTitle>
        <PubDate><Year>2024</Year></PubDate>
        <AuthorList Type="${b.chapter ? "editors" : "authors"}"><Author><LastName>Roe</LastName><Initials>R</Initials></Author></AuthorList>
      </Book>${b.chapter ? `
      <ArticleTitle>${b.chapter}</ArticleTitle>
      <AuthorList Type="authors"><Author><LastName>Poe</LastName><Initials>P</Initials></Author></AuthorList>` : ""}
      <Abstract><AbstractText>Book abstract.</AbstractText></Abstract>
    </BookDocument></PubmedBookArticle>`;

// A <PubmedArticleSet> holding journal articles and books together.
export const efetchXmlWithBooks = (articles: Parameters<typeof efetchXml>[0], books: Array<Parameters<typeof efetchBookXml>[0]>) =>
  efetchXml(articles).replace("</PubmedArticleSet>", `${books.map(efetchBookXml).join("")}</PubmedArticleSet>`);

export const ericJson = (docs: Array<Record<string, unknown>>, numFound = docs.length) =>
  JSON.stringify({ response: { docs, numFound } });

export const ctJson = (studies: Array<{ nctId: string; title?: string; mesh?: string[] }>, totalCount = studies.length) =>
  JSON.stringify({
    totalCount,
    studies: studies.map(s => ({
      protocolSection: {
        identificationModule: { nctId: s.nctId, briefTitle: s.title ?? "A study" },
        statusModule: { overallStatus: "RECRUITING", startDateStruct: { date: "2024-01-01" } },
        descriptionModule: { briefSummary: "Summary." },
        designModule: { studyType: "INTERVENTIONAL", phases: ["PHASE3"] },
        conditionsModule: { conditions: ["Asthma"], keywords: [] },
        sponsorCollaboratorsModule: { leadSponsor: { name: "Test Sponsor" } },
        contactsLocationsModule: { overallOfficials: [{ name: "Smith J" }] },
      },
      derivedSection: {
        conditionBrowseModule: { meshes: (s.mesh ?? []).map(term => ({ term })) },
        interventionBrowseModule: { meshes: [] },
      },
      hasResults: false,
    })),
  });

// PubMed Central. A document summary (esummary, db=pmc) names the PMCID and,
// when the article is also in PubMed, its PMID. `uid` is the PMCID's number.
export const pmcSummaryJson = (docs: Array<{ uid: string; pmid?: string; doi?: string; title?: string; authors?: string[]; journal?: string; year?: string; error?: boolean }>) =>
  JSON.stringify({
    result: {
      uids: docs.map(d => d.uid),
      ...Object.fromEntries(docs.map(d => [d.uid, d.error ? { uid: d.uid, error: "cannot get document summary" } : {
        uid: d.uid,
        title: d.title ?? "Untitled",
        authors: (d.authors ?? ["Doe J"]).map(name => ({ name, authtype: "Author" })),
        fulljournalname: d.journal ?? "Journal of Tests",
        pubdate: `${d.year ?? "2024"} Mar 4`,
        articleids: [
          { idtype: "pmcid", value: `PMC${d.uid}` },
          ...(d.pmid ? [{ idtype: "pmid", value: d.pmid }] : []),
          ...(d.doi ? [{ idtype: "doi", value: d.doi }] : []),
        ],
      }])),
    },
  });

// PMC's own XML (JATS), read only for a record that has no PubMed record.
export const pmcJatsXml = (articles: Array<{ uid: string; abstract?: string; keywords?: string[] }>) =>
  `<?xml version="1.0"?><pmc-articleset>${articles.map(a => `
    <article><front><article-meta>
      <article-id pub-id-type="pmcid">PMC${a.uid}</article-id>
      <abstract><p>${a.abstract ?? "PMC abstract."}</p></abstract>
      <kwd-group>${(a.keywords ?? []).map(k => `<kwd>${k}</kwd>`).join("")}</kwd-group>
    </article-meta></front><body><p>Full text that is never read.</p></body></article>`).join("")}</pmc-articleset>`;
