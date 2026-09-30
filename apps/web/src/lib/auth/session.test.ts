import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { sha256 } from "@/lib/crypto";
import type { Db } from "@/lib/db/db";
import { sessions, users } from "@/lib/db/schema";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import {
  SESSION_COOKIE,
  SESSION_TTL_MS,
  createSession,
  destroySession,
  lookupSession,
  sessionCookieOptions,
} from "./session";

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
});
