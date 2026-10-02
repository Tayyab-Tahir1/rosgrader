import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AttemptManager, CommandResult } from "./attempts";
import type { Logger } from "./logger";

export const SECRET_HEADER = "x-relay-secret";
const MAX_BODY = 4096;

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function secretMatches(given: string | string[] | undefined, expected: string): boolean {
  if (typeof given !== "string" || given.length === 0) return false;
  return timingSafeEqual(digest(given), digest(expected));
}

function send(res: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}): void {
  const payload = body === undefined ? "" : JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...headers,
  });
  res.end(payload);
}

class BodyError extends Error {}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!(req.headers["content-type"] ?? "").startsWith("application/json")) throw new BodyError("content-type");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new BodyError("too large");
    chunks.push(chunk as Buffer);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    // fall through: never echo the body (it may hold a password)
  }
  throw new BodyError("json");
}

const COMMAND_STATUS: Record<CommandResult, number> = { accepted: 202, not_found: 404, not_waiting: 409, invalid: 400, stale: 409, rate_limited: 429 };

/**
 * Relay HTTP API (JSON). Every route except /healthz requires the shared secret header.
 *   POST   /attempts              {email, password, preferredMethod?} → 201 {attemptId}
 *   GET    /attempts/:id[?step=N] → 200 AttemptView (a guided step N the reader already has comes without its screenshot)
 *   POST   /attempts/:id/totp     {code} → 202
 *   POST   /attempts/:id/use-code → 202 (switch from push/number match to a code)
 *   POST   /attempts/:id/choose   {id} → 202 {result, type} (one of the options of the current choose_method state)
 *   POST   /attempts/:id/guided   {step, handle, value?} → 202 (click / fill+Enter on a control of the current guided step)
 *   DELETE /attempts/:id          → 204
 */
export function createRelayServer(manager: AttemptManager, secret: string, log: Logger): Server {
  return createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      if (error instanceof BodyError) return send(res, 400, { error: "bad_request" });
      log.error("http.error", { cause: error instanceof Error ? error.name : typeof error });
      if (!res.headersSent) send(res, 500, { error: "internal" });
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://relay.local");
    const method = req.method ?? "GET";
    if (url.pathname === "/healthz" && method === "GET") return send(res, 200, { ok: true });
    if (!secretMatches(req.headers[SECRET_HEADER], secret)) {
      log.warn("http.unauthorized", { method, path: url.pathname.startsWith("/attempts") ? "/attempts…" : "other" });
      return send(res, 401, { error: "unauthorized" });
    }
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts[0] !== "attempts" || parts.length > 3) return send(res, 404, { error: "not_found" });
    if (parts.length === 1) {
      if (method !== "POST") return send(res, 405, { error: "method_not_allowed" });
      const body = await readJson(req);
      const result = manager.create(body.email, body.password, { preferredMethod: body.preferredMethod });
      if (result.ok) return send(res, 201, { attemptId: result.attemptId });
      const status = result.code === "invalid" ? 400 : 429;
      const headers: Record<string, string> = result.retryAfterSec ? { "retry-after": String(result.retryAfterSec) } : {};
      return send(res, status, { error: result.code, retryAfterSec: result.retryAfterSec }, headers);
    }
    const id = parts[1];
    if (parts.length === 2) {
      if (method === "GET") {
        const seen = Number(url.searchParams.get("step"));
        const view = manager.get(id, Number.isInteger(seen) && url.searchParams.has("step") ? seen : undefined);
        return view ? send(res, 200, view) : send(res, 404, { error: "not_found" });
      }
      if (method === "DELETE") return manager.cancel(id) ? send(res, 204) : send(res, 404, { error: "not_found" });
      return send(res, 405, { error: "method_not_allowed" });
    }
    if (method !== "POST") return send(res, 405, { error: "method_not_allowed" });
    if (parts[2] === "totp") {
      const body = await readJson(req);
      const result = manager.submitTotp(id, body.code);
      return send(res, COMMAND_STATUS[result], { result });
    }
    if (parts[2] === "guided") {
      const body = await readJson(req);
      const value = typeof body.value === "string" ? body.value : undefined;
      const result = manager.guided(id, { step: Number(body.step), handle: Number(body.handle), ...(value !== undefined ? { value } : {}) });
      return send(res, COMMAND_STATUS[result], { result });
    }
    if (parts[2] === "choose") {
      const body = await readJson(req);
      const chosen = manager.choose(id, body.id);
      return send(res, COMMAND_STATUS[chosen.result], chosen);
    }
    if (parts[2] === "use-code") {
      const result = manager.useCode(id);
      return send(res, COMMAND_STATUS[result], { result });
    }
    return send(res, 404, { error: "not_found" });
  }
}
