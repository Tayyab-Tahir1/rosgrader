import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { makeCourse, makeUser } from "@/lib/allocation/testing/synthetic";
import { applyAdminRemoval } from "@/lib/auth/admin-rules";
import { AccessDeniedError, type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { auditLog, courses, mailOutbox, users } from "@/lib/db/schema";
import { renderQueued } from "@/lib/mail/outbox";
import { memoryDb, testEnv } from "@/test/helpers";
import { assertReviewer, effectiveReviewer, reviewerFallbacks, setReviewer } from "./reviewer";

const T0 = new Date("2026-10-01T10:00:00Z");
const day = (n: number) => new Date(T0.getTime() + n * 86_400_000);

let db: Db;
let courseId: number;
let first: Actor;
let second: Actor;
let third: Actor;
let grader: Actor;

function admin(name: string, email: string, since: Date) {
  const u = makeUser(db, "admin", name, email, since);
  db.update(users).set({ adminSince: since }).where(eq(users.id, u.id)).run();
  return { id: u.id, role: "admin" as const };
}

const demote = (id: number) => db.transaction((tx) => applyAdminRemoval(tx, first.id, id, "demote", T0));

beforeEach(() => {
  testEnv();
  db = memoryDb({ safe: true });
  first = admin("Admin First", "first@example.test", day(0));
  second = admin("Admin Second", "second@example.test", day(1));
  third = admin("Admin Third", "third@example.test", day(2));
  grader = { id: makeUser(db, "grader", "Grader Alpha", "g@example.test").id, role: "grader" };
  courseId = makeCourse(db, 37892).id;
});

describe("effectiveReviewer", () => {
  it("nobody chosen: the first admin", () => {
    expect(effectiveReviewer(db, courseId)).toMatchObject({ id: first.id, chosenId: null, fallback: false });
  });

  it("a chosen active admin", () => {
    db.update(courses).set({ reviewerUserId: second.id }).where(eq(courses.id, courseId)).run();
    expect(effectiveReviewer(db, courseId)).toMatchObject({ id: second.id, chosenId: second.id, fallback: false });
  });

  it("the chosen user is demoted: falls back to the first admin and says so", () => {
    db.update(courses).set({ reviewerUserId: second.id }).where(eq(courses.id, courseId)).run();
    demote(second.id);
    expect(effectiveReviewer(db, courseId)).toMatchObject({ id: first.id, chosenId: second.id, fallback: true });
  });

  it("the chosen user is deactivated: falls back; promoting back restores them", () => {
    db.update(courses).set({ reviewerUserId: third.id }).where(eq(courses.id, courseId)).run();
    db.update(users).set({ active: false }).where(eq(users.id, third.id)).run();
    expect(effectiveReviewer(db, courseId)).toMatchObject({ id: first.id, fallback: true });
    db.update(users).set({ active: true }).where(eq(users.id, third.id)).run();
    expect(effectiveReviewer(db, courseId)).toMatchObject({ id: third.id, fallback: false });
  });

  it("a grader id stored by mistake is not a reviewer", () => {
    db.update(courses).set({ reviewerUserId: grader.id }).where(eq(courses.id, courseId)).run();
    expect(effectiveReviewer(db, courseId)).toMatchObject({ id: first.id, fallback: true });
  });

  it("the first admin is the earliest adminSince, ties by user id; deactivating them promotes the next", () => {
    db.update(users).set({ adminSince: day(0) }).where(eq(users.id, second.id)).run();
    expect(effectiveReviewer(db, courseId)?.id).toBe(first.id); // tie on day 0 → lower id
    db.update(users).set({ active: false }).where(eq(users.id, first.id)).run();
    expect(effectiveReviewer(db, courseId)?.id).toBe(second.id);
  });

  it("an unknown course has no reviewer", () => {
    expect(effectiveReviewer(db, 9999)).toBeNull();
  });
});

describe("setReviewer", () => {
  it("only the first admin may change it", () => {
    expect(() => setReviewer(db, second, courseId, third.id, T0)).toThrow(AccessDeniedError);
    expect(() => setReviewer(db, grader, courseId, third.id, T0)).toThrow(AccessDeniedError);
    expect(db.select().from(courses).get()?.reviewerUserId).toBeNull();
    setReviewer(db, first, courseId, second.id, T0);
    expect(db.select().from(courses).get()?.reviewerUserId).toBe(second.id);
  });

  it("audits, and emails the new reviewer (not when nothing changes)", () => {
    setReviewer(db, first, courseId, second.id, T0);
    expect(db.select().from(auditLog).where(eq(auditLog.action, "review.reviewer_set")).all()).toHaveLength(1);
    const mails = db.select().from(mailOutbox).all();
    expect(mails).toHaveLength(1);
    expect(mails[0].toAddress).toBe("second@example.test");
    expect(mails[0].template).toBe("reviewer_assigned");
    expect(db.select().from(mailOutbox).all()[0].status).toBe("suppressed"); // safe mode: allowlist only
    setReviewer(db, first, courseId, second.id, T0);
    expect(db.select().from(mailOutbox).all()).toHaveLength(1);
  });

  it("the queued mail names the course, not students", () => {
    const live = memoryDb();
    const a = makeUser(live, "admin", "Admin First", "first@example.test", day(0));
    const b = makeUser(live, "admin", "Admin Second", "second@example.test", day(1));
    const c = makeCourse(live, 1);
    setReviewer(live, { id: a.id, role: "admin" }, c.id, b.id, T0);
    const row = live.select().from(mailOutbox).get()!;
    expect(row.status).toBe("queued");
    expect(renderQueued(row).text).toContain("IAS0220");
  });

  it("the choice must be an active admin; null resets to the first admin", () => {
    expect(() => setReviewer(db, first, courseId, grader.id, T0)).toThrow(DomainError);
    setReviewer(db, first, courseId, third.id, T0);
    db.update(users).set({ active: false }).where(eq(users.id, third.id)).run();
    expect(() => setReviewer(db, first, courseId, third.id, T0)).toThrow(DomainError);
    setReviewer(db, first, courseId, null, T0);
    expect(db.select().from(courses).get()?.reviewerUserId).toBeNull();
  });

  it("an archived course is read-only", () => {
    db.update(courses).set({ status: "archived" }).where(eq(courses.id, courseId)).run();
    expect(() => setReviewer(db, first, courseId, second.id, T0)).toThrow(/archived/);
  });

  it("if the first admin changes, the new first admin is the one who may set it", () => {
    db.update(users).set({ active: false }).where(eq(users.id, first.id)).run();
    expect(() => setReviewer(db, first, courseId, third.id, T0)).toThrow(AccessDeniedError);
    setReviewer(db, second, courseId, third.id, T0);
    expect(effectiveReviewer(db, courseId)?.id).toBe(third.id);
  });
});

describe("assertReviewer / fallback banner", () => {
  it("only the effective reviewer passes; a grader and other admins do not", () => {
    setReviewer(db, first, courseId, second.id, T0);
    expect(assertReviewer(db, second, courseId).id).toBe(second.id);
    expect(() => assertReviewer(db, first, courseId)).toThrow(AccessDeniedError);
    expect(() => assertReviewer(db, third, courseId)).toThrow(AccessDeniedError);
    expect(() => assertReviewer(db, grader, courseId)).toThrow(AccessDeniedError);
  });

  it("an archived course refuses even the reviewer", () => {
    db.update(courses).set({ status: "archived" }).where(eq(courses.id, courseId)).run();
    expect(() => assertReviewer(db, first, courseId)).toThrow(/archived/);
  });

  it("reports courses whose chosen reviewer is gone", () => {
    expect(reviewerFallbacks(db)).toEqual([]);
    setReviewer(db, first, courseId, second.id, T0);
    expect(reviewerFallbacks(db)).toEqual([]);
    demote(second.id);
    expect(reviewerFallbacks(db)).toEqual([{ courseId, courseName: "IAS0220_EN_2026_sügis", chosenName: "Admin Second", reviewerName: "Admin First" }]);
    setReviewer(db, first, courseId, third.id, T0);
    expect(reviewerFallbacks(db)).toEqual([]);
  });

  it("archived courses never raise the banner", () => {
    setReviewer(db, first, courseId, second.id, T0);
    demote(second.id);
    db.update(courses).set({ status: "archived" }).where(eq(courses.id, courseId)).run();
    expect(reviewerFallbacks(db)).toEqual([]);
  });
});
