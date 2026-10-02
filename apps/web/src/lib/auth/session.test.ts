import { eq } from "drizzle-orm";
import { ResponseCookies } from "next/dist/compiled/@edge-runtime/cookies";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sha256 } from "@/lib/crypto";
import type { Db } from "@/lib/db/db";
import { sessions, users } from "@/lib/db/schema";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import {
  SESSION_COOKIE,
  SESSION_MAX_AGE_MS,
  SESSION_TTL_MS,
  sessionCookieName,
  createSession,
  destroySession,
  lookupSession,
  sessionCookieOptions,
} from "./session";
import { sessionCookieDeletion } from "./cookie";

describe("sessions", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
  });

  it("stores only the hash of the session token", () => {
    const u = insertUser(db, "grader");
    const { token } = createSession(db, u.id, { userAgent: "vitest" });
    const [row] = db.select().from(sessions).all();
    expect(row.id).toBe(sha256(token));
    expect(row.userAgent).toBe("vitest");
    expect(Buffer.from(token, "base64url")).toHaveLength(32);
  });

  it("records how the user signed in (Microsoft sessions keep the same cookie and 7-day cap)", () => {
    const u = insertUser(db, "grader");
    const t0 = new Date("2026-10-01T08:00:00Z");
    const { token } = createSession(db, u.id, { authMethod: "microsoft", now: t0 });
    expect(db.select().from(sessions).get()?.authMethod).toBe("microsoft");
    expect(lookupSession(db, token, new Date(t0.getTime() + SESSION_MAX_AGE_MS + 1))).toBeNull();
  });

  it("looks up a live session and slides its expiry", () => {
    const u = insertUser(db, "grader");
    const t0 = new Date("2026-10-01T08:00:00Z");
    const { token } = createSession(db, u.id, { now: t0 });
    const t1 = new Date(t0.getTime() + 6 * 60 * 60 * 1000);
    const found = lookupSession(db, token, t1);
    expect(found?.user.id).toBe(u.id);
    expect(found?.expiresAt.getTime()).toBe(t1.getTime() + SESSION_TTL_MS);
  });

  it("expires sessions after 12 h of inactivity and deletes them", () => {
    const u = insertUser(db, "grader");
    const t0 = new Date("2026-10-01T08:00:00Z");
    const { token } = createSession(db, u.id, { now: t0 });
    const later = new Date(t0.getTime() + SESSION_TTL_MS + 1);
    expect(lookupSession(db, token, later)).toBeNull();
    expect(db.select().from(sessions).all()).toHaveLength(0);
  });

  it("rejects sessions of deactivated users", () => {
    const u = insertUser(db, "grader");
    const { token } = createSession(db, u.id);
    db.update(users).set({ active: false }).where(eq(users.id, u.id)).run();
    expect(lookupSession(db, token)).toBeNull();
  });

  it("returns null for unknown or empty tokens", () => {
    expect(lookupSession(db, "nope")).toBeNull();
    expect(lookupSession(db, "")).toBeNull();
  });

  it("destroys a session", () => {
    const u = insertUser(db, "grader");
    const { token } = createSession(db, u.id);
    destroySession(db, token);
    expect(lookupSession(db, token)).toBeNull();
  });

  it("builds hardened cookie options", () => {
    const expires = new Date("2026-10-01T20:00:00Z");
    const dev = sessionCookieOptions(expires, false);
    expect(SESSION_COOKIE).toBe("rg_session");
    expect(dev).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/", secure: false, expires });
    expect(sessionCookieOptions(expires, true).secure).toBe(true);
  });

  it("caps a session at 7 days after creation, however active it is", () => {
    const u = insertUser(db, "grader");
    const t0 = new Date("2026-10-01T08:00:00Z");
    const { token } = createSession(db, u.id, { now: t0 });
    let t = t0.getTime();
    while (t + 6 * 3600_000 < t0.getTime() + SESSION_MAX_AGE_MS) {
      t += 6 * 3600_000;
      const found = lookupSession(db, token, new Date(t));
      expect(found).not.toBeNull();
      expect(found!.expiresAt.getTime()).toBeLessThanOrEqual(t0.getTime() + SESSION_MAX_AGE_MS);
    }
    expect(lookupSession(db, token, new Date(t0.getTime() + SESSION_MAX_AGE_MS))).toBeNull();
    expect(SESSION_MAX_AGE_MS).toBe(7 * 24 * 3600_000);
  });
});

describe("session cookie name", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("uses the __Host- prefix in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(sessionCookieName()).toBe("__Host-rg_session");
    vi.stubEnv("NODE_ENV", "development");
    expect(sessionCookieName()).toBe(SESSION_COOKIE);
  });

  it("logout's deletion repeats the attributes, so the __Host- cookie is really cleared (Secure in production)", () => {
    vi.stubEnv("NODE_ENV", "production");
    const headers = new Headers();
    new ResponseCookies(headers).delete(sessionCookieDeletion());
    const header = headers.get("set-cookie") ?? "";
    expect(header).toMatch(/^__Host-rg_session=;/);
    expect(header).toMatch(/; Secure/);
    expect(header).toMatch(/; Path=\//);
    expect(header).toMatch(/Expires=Thu, 01 Jan 1970/);
  });
});
