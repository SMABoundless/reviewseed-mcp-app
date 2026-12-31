// Who may use the server over HTTP.
//
// Everyone it answers shares one computer's allowance at NCBI and OpenAlex, and
// any API keys set for them. So without a secret it serves only the computer it
// runs on. Stdio, which Claude Desktop uses, is not affected.
import { createHash, timingSafeEqual } from "node:crypto";
import type { Request } from "express";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1"]);
const SHORTEST_SECRET = 16;

export interface HttpAccess {
  /** The secret every request must carry, or null when none is set */
  secret: string | null;
  /** The address to listen on */
  host: string;
  /** Set when the settings would leave the server open to anyone; it should not start */
  problem: string | null;
}

export function httpAccess(env: NodeJS.ProcessEnv): HttpAccess {
  const secret = env.MCP_AUTH_TOKEN?.trim() || null;
  const host = env.HOST?.trim() || (secret ? "0.0.0.0" : "127.0.0.1");
  let problem: string | null = null;
  if (secret && secret.length < SHORTEST_SECRET) {
    problem = `MCP_AUTH_TOKEN is too short. Use at least ${SHORTEST_SECRET} characters.`;
  } else if (!secret && (!LOOPBACK.has(host) || env.RENDER)) {
    // Render sets RENDER on its servers. A server listening only to itself there
    // would look like a failed deployment with no reason given.
    problem = "Other computers would be able to use this server without permission. " +
      "Set MCP_AUTH_TOKEN to a secret. To serve this computer only, leave HOST unset.";
  }
  return { secret, host, problem };
}

/** Compares without showing, through timing, how much of the secret matched. */
function sameSecret(given: string, expected: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

/** True when no secret is set, or the request carries it as "Authorization: Bearer <secret>" or "?key=<secret>". */
export function mayUse(secret: string | null, req: Pick<Request, "headers" | "query">): boolean {
  if (!secret) return true;
  const bearer = req.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  if (bearer && sameSecret(bearer, secret)) return true;
  const { key } = req.query;
  return typeof key === "string" && sameSecret(key, secret);
}
