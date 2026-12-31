// Who can reach the HTTP transport: where it listens, and what it refuses.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { request } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import { test, type TestContext } from "node:test";
import { httpAccess } from "../../server/http-access.js";

const SECRET = "a-long-enough-secret";

test("without a secret, only this computer is served", () => {
  assert.deepEqual(httpAccess({}), { secret: null, host: "127.0.0.1", problem: null });
  assert.deepEqual(httpAccess({ MCP_AUTH_TOKEN: "  ", HOST: " " }), { secret: null, host: "127.0.0.1", problem: null });
  assert.equal(httpAccess({ HOST: "::1" }).problem, null);
});

test("with a secret, other computers are served unless HOST says otherwise", () => {
  assert.deepEqual(httpAccess({ MCP_AUTH_TOKEN: SECRET, RENDER: "true" }), { secret: SECRET, host: "0.0.0.0", problem: null });
  assert.deepEqual(httpAccess({ MCP_AUTH_TOKEN: SECRET, HOST: "localhost" }), { secret: SECRET, host: "localhost", problem: null });
});

test("an address others can reach needs a secret of a fair length", () => {
  for (const env of [{ HOST: "0.0.0.0" }, { HOST: "::" }, { HOST: "192.168.1.5" }, { RENDER: "true" }]) {
    assert.match(httpAccess(env).problem ?? "", /Set MCP_AUTH_TOKEN/);
  }
  const { problem } = httpAccess({ MCP_AUTH_TOKEN: "short" });
  assert.match(problem ?? "", /too short/);
});

async function freePort(): Promise<number> {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  probe.close();
  await once(probe, "close");
  return port;
}

/** Starts the real entry point over HTTP and waits until it listens or exits. */
async function start(t: TestContext, env: Record<string, string>) {
  const port = await freePort();
  const child = spawn(process.execPath, ["--import", "tsx", "main.ts"], {
    env: { PATH: process.env.PATH, PORT: String(port), ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => child.kill());
  let log = "";
  const code = await new Promise<number | null>(resolve => {
    const read = (chunk: Buffer) => {
      log += chunk;
      if (log.includes("listening on")) resolve(null);
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("close", resolve);
  });
  return { port, log, code };
}

interface Asked { headers?: Record<string, string>; address?: string; path?: string }

/**
 * Lists the tools, or asks the REST fallback for something it turns down before
 * any database is contacted. node:http is used because fetch does not let a
 * caller set Host.
 */
function ask(port: number, { headers = {}, address = "127.0.0.1", path = "/mcp" }: Asked = {}): Promise<number | string> {
  const post = path.startsWith("/mcp");
  return new Promise(resolve => {
    const req = request({
      host: address, port, path, method: post ? "POST" : "GET", timeout: 5000,
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    }, res => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("timeout", () => req.destroy(Object.assign(new Error("timeout"), { code: "TIMEOUT" })));
    req.on("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? "error"));
    req.end(post ? JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) : undefined);
  });
}

/** This computer's address on its network, if it has one */
const lanAddress = Object.values(networkInterfaces()).flat().find(a => a && !a.internal && a.family === "IPv4")?.address;

/** A search with no query, which the REST fallback answers with 400 */
const EMPTY_SEARCH = "/api/search?q=";

test("the server for this computer refuses other names, web pages and other computers", async t => {
  const { port, log } = await start(t, {});
  assert.match(log, new RegExp(`http://127\\.0\\.0\\.1:${port}/mcp`));
  assert.equal(await ask(port), 200);
  assert.equal(await ask(port, { path: EMPTY_SEARCH }), 400);
  assert.equal(await ask(port, { headers: { host: `localhost:${port}` } }), 200);
  assert.equal(await ask(port, { headers: { origin: "http://localhost:6274" } }), 200);
  for (const path of ["/mcp", EMPTY_SEARCH]) {
    assert.equal(await ask(port, { path, headers: { host: "evil.example" } }), 403);
    assert.equal(await ask(port, { path, headers: { origin: "https://evil.example" } }), 403);
    assert.equal(await ask(port, { path, headers: { origin: "chrome-extension://abcdefgh" } }), 403);
  }
  if (lanAddress) assert.equal(await ask(port, { address: lanAddress }), "ECONNREFUSED");
});

test("the server for other computers asks for the secret", async t => {
  const { port } = await start(t, { MCP_AUTH_TOKEN: SECRET });
  const headers = { host: "mcp.example.org", origin: "https://client.example" };
  assert.equal(await ask(port, { headers }), 401);
  assert.equal(await ask(port, { headers, path: EMPTY_SEARCH }), 401);
  assert.equal(await ask(port, { headers: { ...headers, authorization: "Bearer wrong" } }), 401);
  assert.equal(await ask(port, { headers: { ...headers, authorization: `Bearer ${SECRET}` } }), 200);
  assert.equal(await ask(port, { headers, path: `/mcp?key=${SECRET}` }), 200);
  assert.equal(await ask(port, { headers, path: `${EMPTY_SEARCH}&key=${SECRET}` }), 400);
  if (lanAddress) assert.equal(await ask(port, { address: lanAddress }), 401);
});

test("the server does not start open to other computers", async t => {
  const { code, log } = await start(t, { HOST: "0.0.0.0" });
  assert.equal(code, 1);
  assert.match(log, /Set MCP_AUTH_TOKEN/);
});
