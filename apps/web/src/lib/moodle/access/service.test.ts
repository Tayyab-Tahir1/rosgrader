import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db/db";
import { courses, moodleConnections, users } from "@/lib/db/schema";
import type { ResolvedIdentity } from "@/lib/auth/uniid/moodle-identity";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { markAccessExpired, saveConnection } from "./connections";
import { DomainError } from "@/lib/auth/types";
import { publishAccess, publishAccessCandidates, serviceAccess, serviceAccessState } from "./service";

const NOW = new Date("2026-10-02T09:00:00Z");
let next = 8000;

function connect(db: Db, userId: number, email: string) {
  next += 1;
  const resolved: ResolvedIdentity = {
    identity: { moodleUserId: next, username: email, email, fullName: email, moodleToken: `tok-${email}` },
    capabilities: { checkedAt: NOW.toISOString(), available: [], missing: [] },
    mobileService: true,
  };
  expect(saveConnection(db, userId, resolved, "paste", NOW)).toMatchObject({ ok: true });
}

function course(db: Db, reviewerUserId: number | null = null) {
  return db.insert(courses).values({ moodleCourseId: next++, name: "Course", createdAt: NOW, reviewerUserId, reviewerChosenAt: reviewerUserId ? NOW : null }).returning().get();
}

describe("serviceAccess (sync and file downloads)", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
  });

  it("prefers the course's reviewing admin, then any connected admin", () => {
    const first = insertUser(db, "admin", { email: "first@example.test", adminSince: new Date(1000) });
    const reviewer = insertUser(db, "admin", { email: "reviewer@example.test", adminSince: new Date(2000) });
    const c = course(db, reviewer.id);
    connect(db, first.id, "first@example.test");
    expect(serviceAccess(db, c.id)).toEqual({ userId: first.id, token: "tok-first@example.test" });
    connect(db, reviewer.id, "reviewer@example.test");
    expect(serviceAccess(db, c.id)).toEqual({ userId: reviewer.id, token: "tok-reviewer@example.test" });
  });

  it("skips expired connections and admins who are no longer active admins", () => {
    const a = insertUser(db, "admin", { email: "a@example.test", adminSince: new Date(1000) });
    const b = insertUser(db, "admin", { email: "b@example.test", adminSince: new Date(2000) });
    const c = course(db);
    connect(db, a.id, "a@example.test");
    connect(db, b.id, "b@example.test");
    markAccessExpired(db, a.id, NOW);
    expect(serviceAccess(db, c.id)?.userId).toBe(b.id);
    db.update(users).set({ role: "grader", adminSince: null }).where(eq(users.id, b.id)).run();
    expect(serviceAccess(db, c.id)).toBeNull();
  });

  it("is null with no connected admin: graders wait, admins are asked to connect", () => {
    const admin = insertUser(db, "admin", { email: "a@example.test" });
    const grader = insertUser(db, "grader", { email: "g@example.test" });
    const c = course(db);
    expect(serviceAccess(db, c.id)).toBeNull();
    expect(serviceAccessState(db, c.id, admin)).toEqual({ kind: "connect" });
    expect(serviceAccessState(db, c.id, grader)).toEqual({ kind: "waiting" });
    connect(db, admin.id, "a@example.test");
    expect(serviceAccessState(db, c.id, grader)).toEqual({ kind: "ok" });
    markAccessExpired(db, admin.id, NOW);
    expect(serviceAccessState(db, c.id, admin)).toEqual({ kind: "expired" });
    expect(serviceAccessState(db, c.id, grader)).toEqual({ kind: "waiting" });
  });
});

describe("publishAccess (S46: any working Moodle connection, the reviewer's own first)", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
  });

  it("is the acting admin's own connection when it works, else another connected admin's", () => {
    const reviewer = insertUser(db, "admin", { email: "reviewer@example.test", fullName: "Rita Reviewer" });
    const other = insertUser(db, "admin", { email: "other@example.test", fullName: "Otto Other" });
    connect(db, other.id, "other@example.test");
    expect(publishAccess(db, { id: reviewer.id, role: "admin" })).toEqual({ userId: other.id, token: "tok-other@example.test", via: "fallback", name: "Otto Other" });
    connect(db, reviewer.id, "reviewer@example.test");
    expect(publishAccess(db, { id: reviewer.id, role: "admin" })).toEqual({ userId: reviewer.id, token: "tok-reviewer@example.test", via: "own", name: "Rita Reviewer" });
    expect(publishAccessCandidates(db, { id: reviewer.id, role: "admin" }).map((c) => c.userId)).toEqual([reviewer.id, other.id]);
  });

  it("skips expired, inactive and non-admin connections, and tries one known to lack the grade function last", () => {
    const reviewer = insertUser(db, "admin", { email: "reviewer@example.test" });
    const a = insertUser(db, "admin", { email: "a@example.test" });
    const b = insertUser(db, "admin", { email: "b@example.test" });
    const gone = insertUser(db, "admin", { email: "gone@example.test" });
    for (const [u, e] of [[a, "a@example.test"], [b, "b@example.test"], [gone, "gone@example.test"]] as const) connect(db, u.id, e);
    db.update(moodleConnections).set({ capabilities: { checkedAt: NOW.toISOString(), available: [], missing: ["mod_assign_save_grade"] } }).where(eq(moodleConnections.userId, a.id)).run();
    db.update(users).set({ active: false }).where(eq(users.id, gone.id)).run();
    connect(db, reviewer.id, "reviewer@example.test");
    markAccessExpired(db, reviewer.id, NOW);
    expect(publishAccessCandidates(db, { id: reviewer.id, role: "admin" }).map((c) => c.userId)).toEqual([b.id, a.id]);
    db.update(users).set({ role: "grader", adminSince: null }).where(eq(users.id, b.id)).run();
    expect(publishAccess(db, { id: reviewer.id, role: "admin" }).userId).toBe(a.id);
  });

  it("is refused only when no admin's connection works", () => {
    const reviewer = insertUser(db, "admin", { email: "reviewer@example.test" });
    expect(() => publishAccess(db, { id: reviewer.id, role: "admin" })).toThrow(DomainError);
    try {
      publishAccess(db, { id: reviewer.id, role: "admin" });
    } catch (error) {
      expect(error).toMatchObject({ code: "no_moodle_access", message: expect.stringContaining("Moodle connection") });
    }
    connect(db, reviewer.id, "reviewer@example.test");
    markAccessExpired(db, reviewer.id, NOW);
    expect(() => publishAccess(db, { id: reviewer.id, role: "admin" })).toThrow(/expired/);
  });
});
