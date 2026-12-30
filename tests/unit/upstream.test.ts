// Requests to the databases: a failure is always thrown, in words a reader can
// use, and a service that is down does not hold up a long list.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { fetchUpstream, Questions, timeoutMs } from "../../server/upstream.js";

const servers: http.Server[] = [];
afterEach(() => { for (const s of servers.splice(0)) { s.closeAllConnections(); s.close(); } });
/** A real server on this machine, so that dropped and stalled replies are the real thing. */
async function serve(handler: http.RequestListener): Promise<string> {
  const s = http.createServer(handler);
  servers.push(s);
  await new Promise<void>(res => s.listen(0, "127.0.0.1", res));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}/`;
}

test("an answer is returned with its status and headers, error statuses included", async () => {
  const url = await serve((_q, r) => { r.writeHead(503, { "x-test": "yes" }); r.end('{"a":1}'); });
  const r = await fetchUpstream("ERIC", url);
  assert.deepEqual([r.ok, r.status, r.headers.get("x-test"), await r.text(), await r.json()], [false, 503, "yes", '{"a":1}', { a: 1 }]);
});

test("no answer within the limit names the service and the wait", async () => {
  const url = await serve(() => { /* never answers */ });
  await assert.rejects(fetchUpstream("ERIC", url, 1000), { name: "UpstreamTimeoutError", message: "ERIC did not answer within 1 second. Try again shortly." });
});

test("the limit covers the body too, not only the first byte", async () => {
  const url = await serve((_q, r) => { r.writeHead(200); r.write("{"); });
  await assert.rejects(fetchUpstream("ERIC", url, 100), { name: "UpstreamTimeoutError" });
});

test("a reply cut off part way is a failure, not a short answer", async () => {
  const url = await serve((_q, r) => { r.writeHead(200, { "content-length": "100" }); r.write("{"); setTimeout(() => r.destroy(), 20); });
  await assert.rejects(fetchUpstream("ERIC", url), { message: "The connection to ERIC closed before the whole reply arrived. Try again shortly." });
});

test("a refused connection gives the code, not 'fetch failed'", async () => {
  const url = await serve(() => {});
  const s = servers.pop()!;
  await new Promise(res => s.close(res));
  await assert.rejects(fetchUpstream("ERIC", url), { message: "Could not reach ERIC (ECONNREFUSED). Check the network connection and try again." });
});

test("a web page in place of JSON is explained, without the parser's message", async () => {
  const url = await serve((_q, r) => r.end("<html>Down for maintenance</html>"));
  await assert.rejects((await fetchUpstream("ERIC", url)).json(), { message: "ERIC sent a reply that could not be read. It may be down for maintenance; try again shortly." });
});

test("the time limit comes from the environment, and nonsense there is ignored", () => {
  const before = process.env.REVIEWSEED_TIMEOUT_MS;
  try {
    for (const [value, ms] of [["5000", 5000], ["", 30_000], ["soon", 30_000], ["-1", 30_000]] as const) {
      process.env.REVIEWSEED_TIMEOUT_MS = value;
      assert.equal(timeoutMs(), ms, JSON.stringify(value));
    }
  } finally {
    if (before === undefined) delete process.env.REVIEWSEED_TIMEOUT_MS; else process.env.REVIEWSEED_TIMEOUT_MS = before;
  }
});

test("questions: an answer passes through, a failure is recorded and the next one is still asked", async () => {
  const q = new Questions();
  assert.equal(await q.ask(["a"], async () => 1), 1);
  assert.equal(await q.ask(["b"], async () => { throw new Error("down"); }), undefined);
  assert.equal(await q.ask(["c"], async () => 3), 3);
  assert.deepEqual([[...q.unanswered], q.failure], [["b"], "down"]);
});

test("questions: after two failures in a row the rest are not asked, and are counted as unanswered", async () => {
  const q = new Questions();
  let asked = 0;
  for (const id of ["a", "b", "c", "d"]) await q.ask([id], async () => { asked++; throw new Error(`no ${id}`); });
  assert.equal(asked, 2);
  assert.deepEqual([[...q.unanswered], q.failure], [["a", "b", "c", "d"], "no a"]);
});
