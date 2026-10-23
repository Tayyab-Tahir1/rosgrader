import { timingSafeEqual } from "node:crypto";
import { lstatSync, readFileSync, unlinkSync } from "node:fs";
import path from "node:path";
import { dataDir } from "@/lib/db/db";

/**
 * S48 gate for GET /healthz/ops, the deep check `rosgrader --server-host` / `--server-transfer` run. The web port is
 * also what Funnel serves, so "only from localhost" would not keep the internet out: the caller must prove it can
 * write files as the service user. The CLI writes a fresh random token to `${DATA_DIR}/tmp/ops-check.token` (0600)
 * and sends it in the header; one match deletes the file, so every token works once.
 */
export const OPS_HEADER = "x-rosgrader-ops";
export const OPS_TOKEN_MAX_AGE_MS = 300_000;
const TOKEN_RE = /^[0-9a-f]{64}$/;
// Set by tailscale serve / Funnel (and any reverse proxy): the CLI talks to 127.0.0.1 directly and never sends them.
const PROXY_HEADERS = ["forwarded", "tailscale-funnel-request", "tailscale-user-login"];
// `next start` fills in x-forwarded-for with the socket's peer address when it is missing (base-server.ts), so a direct
// request from the CLI arrives with exactly one loopback address. A proxy appends the real client to whatever it got.
const LOOPBACK_FOR = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

function cameDirect(headers: Headers): boolean {
  if (PROXY_HEADERS.some((name) => headers.has(name))) return false;
  const forwardedFor = headers.get("x-forwarded-for");
  return forwardedFor === null || LOOPBACK_FOR.has(forwardedFor.trim());
}

export function opsTokenPath(dir: string = dataDir()): string {
  return path.join(dir, "tmp", "ops-check.token");
}

export function opsAllowed(headers: Headers, now: number = Date.now(), file: string = opsTokenPath()): boolean {
  if (!cameDirect(headers)) return false;
  const given = headers.get(OPS_HEADER) ?? "";
  if (!TOKEN_RE.test(given)) return false;
  let stored: string;
  try {
    const st = lstatSync(file);
    if (!st.isFile() || st.uid !== process.getuid?.() || (st.mode & 0o777) !== 0o600) return false;
    if (now - st.mtimeMs > OPS_TOKEN_MAX_AGE_MS || st.mtimeMs - now > 60_000) return false;
    stored = readFileSync(file, "utf8").trim();
  } catch {
    return false;
  }
  if (!TOKEN_RE.test(stored) || !timingSafeEqual(Buffer.from(given), Buffer.from(stored))) return false;
  try {
    unlinkSync(file);
  } catch {
    return false;
  }
  return true;
}
