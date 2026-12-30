// Requests to the databases ReviewSeed searches.
//
// A request that fails must never read as "nothing found": a recall check
// would report 0%, an evidence map a gap in the literature, a citation lookup
// a record that does not exist. So a failure is always thrown, with a sentence
// that names the service, and every request has a time limit that covers the
// whole reply.

const TIMEOUT_DEFAULT_MS = 30_000;
/** A positive number of milliseconds from the environment, or the default. */
export function timeoutMs(name = "REVIEWSEED_TIMEOUT_MS"): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : TIMEOUT_DEFAULT_MS;
}

/** A service gave no usable answer. Its message is written for the reader. */
export class UpstreamError extends Error {
  name = "UpstreamError";
}
export class UpstreamTimeoutError extends UpstreamError {
  name = "UpstreamTimeoutError";
  constructor(service: string, ms: number) {
    const s = Math.round(ms / 1000);
    super(`${service} did not answer within ${s} second${s === 1 ? "" : "s"}. Try again shortly.`);
  }
}
export const unreadable = (service: string, cause?: unknown): UpstreamError =>
  new UpstreamError(`${service} sent a reply that could not be read. It may be down for maintenance; try again shortly.`, { cause });

/** A reply read to its end. Like a Response, except that json() explains a body that is not JSON. */
export interface Reply {
  ok: boolean;
  status: number;
  headers: Headers;
  text(): Promise<string>;
  json(): Promise<any>;
}

/** GET `url`. Throws an UpstreamError when the reply does not arrive whole; an error status is returned. */
export async function fetchUpstream(service: string, url: string, ms = timeoutMs()): Promise<Reply> {
  const abort = new AbortController();
  let timedOut = false, answered = false;
  const timer = setTimeout(() => { timedOut = true; abort.abort(); }, ms);
  try {
    const r = await fetch(url, { signal: abort.signal });
    answered = true;
    const body = await r.text();
    return {
      ok: r.ok, status: r.status, headers: r.headers,
      text: async () => body,
      json: async () => {
        try { return JSON.parse(body); } catch (e) { throw unreadable(service, e); }
      },
    };
  } catch (cause) {
    if (timedOut) throw new UpstreamTimeoutError(service, ms);
    if (answered) throw new UpstreamError(`The connection to ${service} closed before the whole reply arrived. Try again shortly.`, { cause });
    const code = (cause as { cause?: { code?: unknown } } | null)?.cause?.code;
    throw new UpstreamError(`Could not reach ${service}${typeof code === "string" ? ` (${code})` : ""}. Check the network connection and try again.`, { cause });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Asks a service one question at a time and keeps track of what it did not
 * answer. After two failures in a row the rest are not asked: a service that
 * is down would otherwise hold up a long list for the full time limit, once
 * for every item.
 */
export class Questions {
  /** What was asked about and not answered */
  readonly unanswered = new Set<string>();
  /** Why the first of them failed */
  failure: string | null = null;
  private inARow = 0;

  /** The answer, or undefined when the service gave none. `about` names what is then left unanswered. */
  async ask<T>(about: string[], question: () => Promise<T>): Promise<T | undefined> {
    if (this.inARow < 2) {
      try {
        const answer = await question();
        this.inARow = 0;
        return answer;
      } catch (e) {
        this.inARow++;
        this.failure ??= e instanceof Error ? e.message : String(e);
      }
    }
    about.forEach(a => this.unanswered.add(a));
    return undefined;
  }
}
