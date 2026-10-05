import { graderEmailLinks, graderLinkSuggestions, sheetGradings } from "@/lib/db/schema";
import { addGraderLink } from "@/lib/history/responses/links";
import { and, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { makeAllocation, makeCourse, makeStudents, makeTask, makeUser, TEST_EPOCH } from "@/lib/allocation/testing/synthetic";
import type { Db } from "@/lib/db/db";
import { allocations, auditLog, type Course, courses, invites, pendingAllocations, pendingGraders, type Student, type Task, tasks, users } from "@/lib/db/schema";
import { identity, memoryDb, testEnv, legacyInvite } from "@/test/helpers";
import { admitIdentity } from "./gate";
import { availablePendingGraders, claimedExcelNames, createEmailedInvite, resendInvite, revokeInvite } from "./invites";
import { admitMicrosoftIdentity } from "./microsoft/gate";
import { type Actor, DomainError } from "./types";

const tokenOf = (link: string) => link.split("/invite/")[1];

describe("invites for a workbook grader: claiming their history", () => {
  let db: Db;
  let admin: Actor;
  let course: Course;
  let t1: Task;
  let t2: Task;
  let roster: Student[];
  let dimitris: number;
  let juhan: number;

  const pending = (excelName: string) =>
    db.insert(pendingGraders).values({ courseId: course.id, excelName, nameKey: excelName.toLowerCase(), createdAt: TEST_EPOCH }).returning().get().id;
  const row = (taskId: number, studentId: number, pendingGraderId: number) => db.insert(pendingAllocations).values({ taskId, studentId, pendingGraderId }).run();
  const pg = (id: number) => db.select().from(pendingGraders).where(eq(pendingGraders.id, id)).get()!;
  const allocOf = (taskId: number, studentId: number) =>
    db.select().from(allocations).where(and(eq(allocations.taskId, taskId), eq(allocations.studentId, studentId))).get();

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    admin = { id: makeUser(db, "admin", "Admin Boss", "boss@example.test").id, role: "admin" };
    course = makeCourse(db, 701);
    t1 = makeTask(db, course.id, "Task 1", 1, null);
    t2 = makeTask(db, course.id, "Task 2", 2, null);
    roster = makeStudents(db, course.id, 3, 900300);
    dimitris = pending("Dimitris");
    juhan = pending("Juhan");
    row(t1.id, roster[0].id, dimitris);
    row(t1.id, roster[1].id, dimitris);
    row(t2.id, roster[2].id, dimitris);
    row(t2.id, roster[0].id, juhan);
  });

  it("lists unclaimed names without a pending invite; an invite reserves the name, revoking frees it", () => {
    expect(availablePendingGraders(db, admin, course.id).map((p) => p.excelName)).toEqual(["Dimitris", "Juhan"]);
    const { invite } = legacyInvite(db, admin, { role: "grader", pendingGraderId: dimitris });
    expect(db.select().from(invites).where(eq(invites.id, invite.id)).get()!.pendingGraderId).toBe(dimitris);
    expect(availablePendingGraders(db, admin, course.id).map((p) => p.excelName)).toEqual(["Juhan"]);
    expect(() => legacyInvite(db, admin, { role: "grader", pendingGraderId: dimitris })).toThrow(DomainError);
    revokeInvite(db, admin, invite.id);
    expect(availablePendingGraders(db, admin, course.id).map((p) => p.excelName)).toEqual(["Dimitris", "Juhan"]);
    expect(() => legacyInvite(db, admin, { role: "grader", pendingGraderId: 9999 })).toThrow(/not found/i);
  });

  it("a resent invite keeps the name it was made for", () => {
    const { invite } = createEmailedInvite(db, admin, { role: "grader", email: "d@example.test", pendingGraderId: dimitris });
    const again = resendInvite(db, admin, invite.id);
    expect(again.invite.pendingGraderId).toBe(dimitris);
  });

  it("redeeming moves the rows into allocations where nobody holds the student; clashes stay as history", () => {
    const laura = makeUser(db, "grader", "Laura Testova", "laura@example.test");
    makeAllocation(db, t2.id, roster[2].id, laura.id); // clash: Task 2 / student 3 is already Laura's
    const { link } = legacyInvite(db, admin, { role: "grader", pendingGraderId: dimitris });

    const result = admitIdentity(db, identity({ email: "dimitris@example.test" }), tokenOf(link), TEST_EPOCH);
    expect(result).toMatchObject({ ok: true, via: "invite" });
    const userId = (result as { userId: number }).userId;

    expect(allocOf(t1.id, roster[0].id)).toMatchObject({ graderId: userId, assignedBy: admin.id });
    expect(allocOf(t1.id, roster[1].id)?.graderId).toBe(userId);
    expect(allocOf(t2.id, roster[2].id)?.graderId).toBe(laura.id);
    const left = db.select().from(pendingAllocations).where(eq(pendingAllocations.pendingGraderId, dimitris)).all();
    expect(left.map((r) => [r.taskId, r.studentId])).toEqual([[t2.id, roster[2].id]]);
    expect(pg(dimitris)).toMatchObject({ claimedBy: userId });
    expect(pg(juhan).claimedBy).toBeNull();

    const actions = db.select().from(auditLog).all();
    expect(actions.find((a) => a.action === "history.claimed")).toMatchObject({ actorId: userId, meta: { pendingGraderId: dimitris, excelName: "Dimitris", moved: 2, clashes: 1 } });
    expect(actions.find((a) => a.action === "history.clash")).toMatchObject({ target: `task:${t2.id}/student:${roster[2].id}`, meta: { heldBy: laura.id } });
    expect(claimedExcelNames(db).get(userId)).toEqual(["Dimitris"]);
    expect(availablePendingGraders(db, admin, course.id).map((p) => p.excelName)).toEqual(["Juhan"]);
  });

  it("redeeming also moves their imported sheet gradings (S26) to the new user", () => {
    const sheetRow = (pendingGraderId: number, studentId: number) =>
      db
        .insert(sheetGradings)
        .values({ taskId: t1.id, studentId, pendingGraderId, graderLabel: "Dimitris", gradedAt: TEST_EPOCH, answers: {}, source: "upload", sourceRef: "x", rowKey: `k${studentId}${pendingGraderId}`, importedAt: TEST_EPOCH, updatedAt: TEST_EPOCH })
        .returning()
        .get().id;
    const mine = sheetRow(dimitris, roster[0].id);
    const theirs = sheetRow(juhan, roster[1].id);
    const { link } = legacyInvite(db, admin, { role: "grader", pendingGraderId: dimitris });
    const userId = (admitIdentity(db, identity({ email: "dimitris@example.test" }), tokenOf(link), TEST_EPOCH) as { userId: number }).userId;
    const byId = (id: number) => db.select().from(sheetGradings).where(eq(sheetGradings.id, id)).get()!;
    expect(byId(mine)).toMatchObject({ graderUserId: userId, pendingGraderId: null });
    expect(byId(theirs)).toMatchObject({ graderUserId: null, pendingGraderId: juhan });
    expect(db.select().from(auditLog).all().find((a) => a.action === "history.claimed")?.meta).toMatchObject({ sheetGradings: 1 });
  });

  it("redeeming moves the Excel name's sheet-email links to the new user (S26b)", () => {
    addGraderLink(db, admin, { email: "d.alias@example.test", target: { kind: "pending", pendingGraderId: dimitris } }, TEST_EPOCH);
    addGraderLink(db, admin, { email: "j.alias@example.test", target: { kind: "pending", pendingGraderId: juhan } }, TEST_EPOCH);
    const { link } = legacyInvite(db, admin, { role: "grader", pendingGraderId: dimitris });
    const userId = (admitIdentity(db, identity({ email: "dimitris@example.test" }), tokenOf(link), TEST_EPOCH) as { userId: number }).userId;
    const links = db.select().from(graderEmailLinks).all();
    expect(links.find((l) => l.email === "d.alias@example.test")).toMatchObject({ userId, pendingGraderId: null });
    expect(links.find((l) => l.email === "j.alias@example.test")).toMatchObject({ userId: null, pendingGraderId: juhan });
    expect(db.select().from(auditLog).all().find((a) => a.action === "history.claimed")?.meta).toMatchObject({ links: 1 });
  });

  describe("first sign-in: imported rows kept under the account's email", () => {
    const labelRow = (label: string, studentId: number) =>
      db
        .insert(sheetGradings)
        .values({ taskId: t1.id, studentId, graderLabel: label, gradedAt: TEST_EPOCH, answers: {}, source: "upload", sourceRef: "upload", rowKey: `l${studentId}${label}`, importedAt: TEST_EPOCH, updatedAt: TEST_EPOCH })
        .returning()
        .get().id;
    const byId = (id: number) => db.select().from(sheetGradings).where(eq(sheetGradings.id, id)).get()!;
    const actions = () => db.select().from(auditLog).all();

    it("Moodle sign-in on an unbound invite (the profile email is editable): nothing attached, a suggestion for the admin", () => {
      const exact = labelRow("New.Grader@example.test", roster[0].id);
      const { link } = legacyInvite(db, admin, { role: "grader" });
      const userId = (admitIdentity(db, identity({ email: "new.grader@example.test" }), tokenOf(link), TEST_EPOCH) as { userId: number }).userId;
      expect(byId(exact)).toMatchObject({ graderUserId: null });
      expect(db.select().from(graderLinkSuggestions).all()).toEqual([expect.objectContaining({ userId, email: "new.grader@example.test", rows: 1, resolvedAt: null })]);
      expect(db.select({ v: users.emailVouched }).from(users).where(eq(users.id, userId)).get()).toEqual({ v: false });
      expect(actions().find((a) => a.action === "history.link_suggested")).toMatchObject({ actorId: userId, meta: { email: "new.grader@example.test", rows: 1 } });
      expect(actions().find((a) => a.action === "history.sheet_rows_attached")).toBeUndefined();
    });

    it("no matching rows: no suggestion either", () => {
      const { link } = legacyInvite(db, admin, { role: "grader" });
      admitIdentity(db, identity({ email: "nobody.rows@example.test" }), tokenOf(link), TEST_EPOCH);
      expect(db.select().from(graderLinkSuggestions).all()).toEqual([]);
    });

    it("the invite's admin-typed email is the account email: attached (audited); other labels stay", () => {
      const exact = labelRow("New.Grader@example.test", roster[0].id);
      const other = labelRow("new.grader.alias@example.test", roster[1].id);
      const { link } = legacyInvite(db, admin, { role: "grader", boundEmail: "New.Grader@example.test" });
      const userId = (admitIdentity(db, identity({ email: "new.grader@example.test" }), tokenOf(link), TEST_EPOCH) as { userId: number }).userId;
      expect(byId(exact)).toMatchObject({ graderUserId: userId });
      expect(byId(other)).toMatchObject({ graderUserId: null });
      expect(actions().find((a) => a.action === "history.sheet_rows_attached")).toMatchObject({ actorId: userId, meta: { rows: 1 } });
      expect(db.select().from(graderLinkSuggestions).all()).toEqual([]);
    });

    it("the invite is bound to the Moodle username, not the email: not vouched, a suggestion", () => {
      const exact = labelRow("someone.else@example.test", roster[0].id);
      const { link } = legacyInvite(db, admin, { role: "grader", boundEmail: "tatahi@example.test" });
      admitIdentity(db, identity({ username: "tatahi@example.test", email: "someone.else@example.test" }), tokenOf(link), TEST_EPOCH);
      expect(byId(exact)).toMatchObject({ graderUserId: null });
      expect(db.select().from(graderLinkSuggestions).all()).toHaveLength(1);
    });

    it("Microsoft sign-in (tenant-pinned directory email): attached", () => {
      const exact = labelRow("ms.new@example.test", roster[0].id);
      const { link } = legacyInvite(db, admin, { role: "grader" });
      const tid = "11111111-2222-4333-8444-555555555555";
      const result = admitMicrosoftIdentity(db, { oid: "00000098-aaaa-4bbb-8ccc-dddddddddddd", tid, upn: "ms.new@example.test", email: "ms.new@example.test", name: "Ms New" }, tokenOf(link));
      expect(byId(exact)).toMatchObject({ graderUserId: (result as { userId: number }).userId });
      expect(db.select().from(graderLinkSuggestions).all()).toEqual([]);
    });
  });

  it("works the same through the Microsoft gate (same transaction helper)", () => {
    const { link } = legacyInvite(db, admin, { role: "grader", pendingGraderId: juhan });
    const tid = "11111111-2222-4333-8444-555555555555";
    const result = admitMicrosoftIdentity(db, { oid: "00000099-aaaa-4bbb-8ccc-dddddddddddd", tid, upn: "juhan@example.test", email: "juhan@example.test", name: "Juhan J" }, tokenOf(link));
    expect(result).toMatchObject({ ok: true, via: "invite" });
    expect(allocOf(t2.id, roster[0].id)?.graderId).toBe((result as { userId: number }).userId);
    expect(pg(juhan).claimedBy).toBe((result as { userId: number }).userId);
  });

  it("moves nothing when the invite was already used (the whole login rolls back)", () => {
    const { link } = legacyInvite(db, admin, { role: "grader", pendingGraderId: dimitris });
    db.run(sql`CREATE TRIGGER lose_race BEFORE UPDATE ON invites BEGIN SELECT RAISE(IGNORE); END`);
    expect(admitIdentity(db, identity({ email: "late@example.test" }), tokenOf(link))).toEqual({ ok: false, reason: "invite_used" });
    expect(db.select().from(allocations).all()).toHaveLength(0);
    expect(db.select().from(pendingAllocations).all()).toHaveLength(4);
    expect(pg(dimitris).claimedBy).toBeNull();
    expect(db.select().from(users).where(eq(users.email, "late@example.test")).get()).toBeUndefined();
  });

  it("a revoked invite cannot claim the name", () => {
    const { link, invite } = legacyInvite(db, admin, { role: "grader", pendingGraderId: dimitris });
    revokeInvite(db, admin, invite.id);
    expect(admitIdentity(db, identity({ email: "x@example.test" }), tokenOf(link))).toEqual({ ok: false, reason: "invite_revoked" });
    expect(pg(dimitris).claimedBy).toBeNull();
    expect(db.select().from(allocations).all()).toHaveLength(0);
  });

  it("only admins see or reserve pending graders", () => {
    const grader = { id: makeUser(db, "grader", "G", "g@example.test").id, role: "grader" as const };
    expect(() => availablePendingGraders(db, grader, course.id)).toThrow();
    expect(() => legacyInvite(db, grader, { role: "grader", pendingGraderId: dimitris })).toThrow();
  });

  it("leaves rows of removed tasks as history instead of allocating them", () => {
    db.update(tasks).set({ removedAt: TEST_EPOCH }).where(eq(tasks.id, t2.id)).run();
    const { link } = legacyInvite(db, admin, { role: "grader", pendingGraderId: dimitris });
    const result = admitIdentity(db, identity({ email: "d2@example.test" }), tokenOf(link));
    expect(result).toMatchObject({ ok: true });
    expect(allocOf(t2.id, roster[2].id)).toBeUndefined();
    expect(db.select().from(pendingAllocations).where(eq(pendingAllocations.pendingGraderId, dimitris)).all()).toHaveLength(1);
  });

  it("leaves rows of an archived course as history", () => {
    const { link } = legacyInvite(db, admin, { role: "grader", pendingGraderId: dimitris });
    db.update(courses).set({ status: "archived" }).where(eq(courses.id, course.id)).run();
    admitIdentity(db, identity({ email: "arch@example.test" }), tokenOf(link));
    expect(db.select().from(allocations).all()).toHaveLength(0);
    expect(db.select().from(pendingAllocations).where(eq(pendingAllocations.pendingGraderId, dimitris)).all()).toHaveLength(3);
  });

  it("an invite for a name claimed meanwhile admits the person but moves nothing (history.claim_skipped)", () => {
    const { link } = legacyInvite(db, admin, { role: "grader", pendingGraderId: dimitris });
    const other = makeUser(db, "grader", "Other Claimer", "other@example.test");
    db.update(pendingGraders).set({ claimedBy: other.id, claimedAt: TEST_EPOCH }).where(eq(pendingGraders.id, dimitris)).run();
    expect(admitIdentity(db, identity({ email: "late2@example.test" }), tokenOf(link))).toMatchObject({ ok: true });
    expect(pg(dimitris).claimedBy).toBe(other.id);
    expect(db.select().from(allocations).all()).toHaveLength(0);
    expect(db.select().from(auditLog).where(eq(auditLog.action, "history.claim_skipped")).get()).toMatchObject({ meta: { pendingGraderId: dimitris, claimedBy: other.id } });
  });

  it("refuses an invite for a name that was already claimed", () => {
    db.update(pendingGraders).set({ claimedBy: admin.id, claimedAt: TEST_EPOCH }).where(eq(pendingGraders.id, juhan)).run();
    expect(() => legacyInvite(db, admin, { role: "grader", pendingGraderId: juhan })).toThrow(expect.objectContaining({ code: "pending_claimed" }));
  });
});
