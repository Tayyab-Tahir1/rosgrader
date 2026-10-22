import { beforeEach, describe, expect, it, vi } from "vitest";
import { encrypt } from "@/lib/crypto";
import type { Db } from "@/lib/db/db";
import { moodleConnections } from "@/lib/db/schema";
import { MoodleAuthError, MoodleTransportError } from "@/lib/moodle/errors";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { type OpsDeps, opsCheck } from "./check";

const NOW = new Date("2026-10-22T09:00:00Z");
let db: Db;

function connect(userId: number, encToken: string, status: "ok" | "expired" = "ok") {
  db.insert(moodleConnections)
    .values({ userId, moodleUserId: 7000 + userId, username: `u${userId}`, encToken, status, connectedAt: NOW, lastOkAt: NOW })
    .run();
}

function deps(over: Partial<OpsDeps> = {}): OpsDeps {
  const fetchImpl = vi.fn(async (url: string | URL | Request) => {
    const u = String(url);
    if (u.endsWith("/healthz")) return Response.json({ ok: true });
    if (u.endsWith("/health")) return Response.json({ status: "ok", ros: true, build_available: true });
    return new Response("no", { status: 404 });
  }) as unknown as typeof fetch;
  return {
    db,
    env: { SMTP_USER: "noreply@example.test", SMTP_APP_PASSWORD: "abcd efgh ijkl mnop", CHECKER_URL: "http://127.0.0.1:7791" },
    fetch: fetchImpl,
    siteInfo: vi.fn(async () => ({ sitename: "Moodle" })),
    verifySmtp: vi.fn(async () => true),
    readFile: () => JSON.stringify({ client_email: "sa@example.test", private_key: "-----BEGIN PRIVATE KEY-----" }),
    ...over,
  };
}

beforeEach(() => {
  testEnv();
  db = memoryDb();
});

describe("opsCheck", () => {
  it("reports every connection as working when they do, without any secret value", async () => {
    const admin = insertUser(db, "admin");
    connect(admin.id, encrypt("tok-secret-moodle"));
    const d = deps({ env: { ...deps().env, GOOGLE_SA_JSON: "/conf/google-sa.json", MS_CLIENT_ID: "client-id" } });
    const report = await opsCheck(d);
    expect(report.moodle).toEqual({ connections: 1, decryptable: 1, serviceOk: true, live: "ok" });
    expect(d.siteInfo).toHaveBeenCalledWith("tok-secret-moodle");
    expect(report.mail).toEqual({ configured: true, verify: "ok" });
    expect(report.google).toEqual({ configured: true, readable: true });
    expect(report.microsoft.configured).toBe(true);
    expect(report.microsoft.redirectUri).toMatch(/\/login\/microsoft\/callback$/);
    expect(report.relay).toEqual({ ok: true });
    expect(report.checker).toEqual({ ok: true, ros: true, buildAvailable: true });
    const text = JSON.stringify(report);
    for (const secret of ["tok-secret-moodle", "abcd efgh", "PRIVATE KEY"]) expect(text).not.toContain(secret);
  });

  it("counts tokens the key cannot decrypt (a secret key that did not move) and skips the live call without one", async () => {
    const admin = insertUser(db, "admin");
    connect(admin.id, "not-a-valid-ciphertext");
    const d = deps();
    const report = await opsCheck(d);
    expect(report.moodle).toEqual({ connections: 1, decryptable: 0, serviceOk: false, live: "none" });
    expect(d.siteInfo).not.toHaveBeenCalled();
  });

  it("tells a refused Moodle token from an unreachable Moodle", async () => {
    const admin = insertUser(db, "admin");
    connect(admin.id, encrypt("tok"));
    const refused = await opsCheck(deps({ siteInfo: async () => Promise.reject(new MoodleAuthError("invalidtoken", "Invalid token")) }));
    expect(refused.moodle.live).toBe("refused");
    const down = await opsCheck(deps({ siteInfo: async () => Promise.reject(new MoodleTransportError("ECONNREFUSED")) }));
    expect(down.moodle.live).toBe("unreachable");
  });

  it("reports SMTP auth failures, unreachable SMTP and no SMTP at all", async () => {
    const auth = await opsCheck(deps({ verifySmtp: async () => Promise.reject(Object.assign(new Error("bad"), { code: "EAUTH" })) }));
    expect(auth.mail).toEqual({ configured: true, verify: "auth" });
    const down = await opsCheck(deps({ verifySmtp: async () => Promise.reject(Object.assign(new Error("x"), { code: "ETIMEDOUT" })) }));
    expect(down.mail.verify).toBe("unreachable");
    const off = await opsCheck(deps({ env: {} }));
    expect(off.mail).toEqual({ configured: false, verify: "off" });
  });

  it("an unreadable Google key, a down relay and a down checker show as not ok", async () => {
    const fetchDown = (async () => Promise.reject(new Error("ECONNREFUSED"))) as unknown as typeof fetch;
    const report = await opsCheck(deps({ env: { GOOGLE_SA_JSON: "/missing.json" }, readFile: () => { throw new Error("ENOENT"); }, fetch: fetchDown }));
    expect(report.google).toEqual({ configured: true, readable: false });
    expect(report.relay.ok).toBe(false);
    expect(report.checker).toEqual({ ok: false, ros: false, buildAvailable: false });
  });
});
