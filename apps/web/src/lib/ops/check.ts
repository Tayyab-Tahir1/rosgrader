import { readFileSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import nodemailer from "nodemailer";
import { baseUrl } from "@/lib/auth/invites";
import { relayUrl } from "@/lib/auth/uniid/config";
import { dataDir, type Db, getDb } from "@/lib/db/db";
import { moodleConnections, users } from "@/lib/db/schema";
import { type Env, smtpConfigured, smtpOptions } from "@/lib/mail/transport";
import { serviceOk } from "@/lib/moodle/access/alerts";
import { accessOf } from "@/lib/moodle/access/connections";
import { moodleClientFromEnv } from "@/lib/moodle/client";
import { MoodleTransportError } from "@/lib/moodle/errors";
import { appVersion } from "@/lib/version";

/**
 * S48 deep check behind GET /healthz/ops: are the connections that moved with a server transfer working here?
 * Booleans, counts and non-secret strings only. Read-only: unlike the Moodle watch it never marks a connection expired
 * or raises alerts, and the SMTP check logs in without sending anything.
 */
export interface OpsReport {
  version: string;
  dataDir: string;
  baseUrl: string;
  moodle: { connections: number; decryptable: number; serviceOk: boolean; live: "ok" | "refused" | "unreachable" | "none" };
  mail: { configured: boolean; verify: "ok" | "auth" | "unreachable" | "off" };
  google: { configured: boolean; readable: boolean };
  microsoft: { configured: boolean; redirectUri: string };
  relay: { ok: boolean };
  checker: { ok: boolean; ros: boolean; buildAvailable: boolean };
}

export interface OpsDeps {
  db: Pick<Db, "select">;
  env: Env;
  fetch: typeof fetch;
  siteInfo: (token: string) => Promise<unknown>;
  verifySmtp: (env: Env) => Promise<unknown>;
  readFile: (file: string) => string;
}

export const OPS_STEP_TIMEOUT_MS = 10_000;

class Timeout extends Error {}

function within<T>(promise: Promise<T>, ms: number = OPS_STEP_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Timeout("timed out")), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

function defaultDeps(): OpsDeps {
  return {
    db: getDb(),
    env: process.env,
    fetch,
    siteInfo: (token) => moodleClientFromEnv().getSiteInfo(token),
    verifySmtp: (env) =>
      nodemailer
        .createTransport({ ...smtpOptions(env), connectionTimeout: OPS_STEP_TIMEOUT_MS, greetingTimeout: OPS_STEP_TIMEOUT_MS, socketTimeout: OPS_STEP_TIMEOUT_MS })
        .verify(),
    readFile: (file) => readFileSync(file, "utf8"),
  };
}

async function moodleCheck(deps: OpsDeps): Promise<OpsReport["moodle"]> {
  const all = deps.db.select({ userId: moodleConnections.userId, encToken: moodleConnections.encToken }).from(moodleConnections).all();
  const decryptable = all.filter((row) => accessOf(row) !== null).length;
  const usable = deps.db
    .select({ userId: moodleConnections.userId, encToken: moodleConnections.encToken })
    .from(moodleConnections)
    .innerJoin(users, eq(users.id, moodleConnections.userId))
    .where(and(eq(moodleConnections.status, "ok"), eq(users.role, "admin"), eq(users.active, true)))
    .all();
  const access = usable.map((row) => accessOf(row)).find((a) => a !== null);
  let live: OpsReport["moodle"]["live"] = "none";
  if (access) {
    try {
      await within(deps.siteInfo(access.token));
      live = "ok";
    } catch (error) {
      live = error instanceof MoodleTransportError || error instanceof Timeout ? "unreachable" : "refused";
    }
  }
  return { connections: all.length, decryptable, serviceOk: serviceOk(deps.db), live };
}

async function mailCheck(deps: OpsDeps): Promise<OpsReport["mail"]> {
  if (!smtpConfigured(deps.env)) return { configured: false, verify: "off" };
  try {
    await within(deps.verifySmtp(deps.env));
    return { configured: true, verify: "ok" };
  } catch (error) {
    return { configured: true, verify: (error as { code?: string }).code === "EAUTH" ? "auth" : "unreachable" };
  }
}

function googleCheck(deps: OpsDeps): OpsReport["google"] {
  const file = deps.env.GOOGLE_SA_JSON?.trim();
  if (!file) return { configured: false, readable: false };
  try {
    const key = JSON.parse(deps.readFile(file)) as { client_email?: unknown; private_key?: unknown };
    return { configured: true, readable: typeof key.client_email === "string" && typeof key.private_key === "string" };
  } catch {
    return { configured: true, readable: false };
  }
}

async function getJson(deps: OpsDeps, url: string): Promise<Record<string, unknown> | null> {
  try {
    const res = await within(deps.fetch(url, { cache: "no-store" }));
    if (!res.ok) return null;
    return (await within(res.json())) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export async function opsCheck(deps: OpsDeps = defaultDeps()): Promise<OpsReport> {
  const checkerUrl = (deps.env.CHECKER_URL || "http://127.0.0.1:7791").trim().replace(/\/+$/, "");
  const [moodle, mail, relay, checker] = await Promise.all([
    moodleCheck(deps),
    mailCheck(deps),
    getJson(deps, `${relayUrl()}/healthz`),
    getJson(deps, `${checkerUrl}/health`),
  ]);
  return {
    version: appVersion().version,
    dataDir: dataDir(),
    baseUrl: baseUrl(),
    moodle,
    mail,
    google: googleCheck(deps),
    microsoft: { configured: Boolean(deps.env.MS_CLIENT_ID?.trim()), redirectUri: `${baseUrl()}/login/microsoft/callback` },
    relay: { ok: relay?.ok === true },
    checker: { ok: checker !== null, ros: checker?.ros === true, buildAvailable: checker?.build_available === true },
  };
}
