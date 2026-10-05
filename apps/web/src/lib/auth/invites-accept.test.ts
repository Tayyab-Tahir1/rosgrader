import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { makeCourse, makeStudents, makeTask, makeUser, TEST_EPOCH } from "@/lib/allocation/testing/synthetic";
import { sha256 } from "@/lib/crypto";
import type { Db } from "@/lib/db/db";
import { allocations, auditLog, invites, mailOutbox, notifications, pendingAllocations, pendingGraders, userPasswords, users } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";
import { acceptInvite } from "./invites-accept";
import { createEmailedInvite, previewInvite } from "./invites";
import { signInWithPassword } from "./password/accounts";
import { hashSlots } from "./password/hash";
import { resetPasswordLimits } from "./password/limits";
import type { Actor } from "./types";

const NOW = new Date("2026-10-05T10:00:00Z");
const PW = "correct horse battery";
const tokenOf = (link: string) => link.split("/invite/")[1];

let db: Db;
let admin: Actor;

beforeEach(() => {
  testEnv();
  resetPasswordLimits();
  db = memoryDb();
  admin = { id: makeUser(db, "admin", "Admin Boss", "boss@example.test").id, role: "admin" };
});

function invite(email: string, role: "admin" | "grader" = "grader", pendingGraderId: number | null = null) {
  return tokenOf(createEmailedInvite(db, admin, { role, email, pendingGraderId }, NOW).link);
}

describe("acceptInvite", () => {
  it("creates the account with the bound email as email and username, the typed name and a password, and signs in with it", async () => {
    const token = invite("New.Grader@Gmail.example.test");
    const result = await acceptInvite(db, token, { fullName: "  New   Grader ", password: PW }, NOW);
    expect(result.ok).toBe(true);
    const userId = (result as { userId: number }).userId;
    const user = db.select().from(users).where(eq(users.id, userId)).get()!;
    expect(user).toMatchObject({ email: "new.grader@gmail.example.test", username: "new.grader@gmail.example.test", fullName: "New Grader", role: "grader", emailVouched: true, invitedBy: admin.id, moodleUserId: null, adminSince: null });
    expect(user.lastLoginAt).toEqual(NOW);
    expect(db.select().from(userPasswords).where(eq(userPasswords.userId, userId)).get()?.setAt).toEqual(NOW);
    expect(db.select().from(invites).get()!.usedBy).toBe(userId);
    const actions = db.select().from(auditLog).all().map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["invite.redeem", "password.create"]));
    expect(db.select().from(notifications).all().length).toBeGreaterThan(0);
    expect(db.select().from(mailOutbox).all().map((m) => [m.toAddress, m.template]).at(-1)).toEqual(["new.grader@gmail.example.test", "security_notice"]);
    expect(await signInWithPassword(db, { login: "new.grader@gmail.example.test", password: PW, clientKey: "c" }, NOW)).toMatchObject({ ok: true, userId });
  });

  it("an admin invite makes an admin with adminSince", async () => {
    const result = await acceptInvite(db, invite("second.admin@example.test", "admin"), { fullName: "Second Admin", password: PW }, NOW);
    const user = db.select().from(users).where(eq(users.id, (result as { userId: number }).userId)).get()!;
    expect(user).toMatchObject({ role: "admin", adminSince: NOW });
  });

  it("claims the linked workbook grader's history and suggests that name in the preview", async () => {
    const course = makeCourse(db, 801);
    const task = makeTask(db, course.id, "Task 1", 1, null);
    const [student] = makeStudents(db, course.id, 1, 900400);
    const pg = db.insert(pendingGraders).values({ courseId: course.id, excelName: "Dimitris K", nameKey: "dimitris k", createdAt: TEST_EPOCH }).returning().get();
    db.insert(pendingAllocations).values({ taskId: task.id, studentId: student.id, pendingGraderId: pg.id }).run();
    const token = invite("dimitris@example.test", "grader", pg.id);
    expect(previewInvite(db, token, NOW)?.suggestedName).toBe("Dimitris K");
    const result = await acceptInvite(db, token, { fullName: "Dimitris K", password: PW }, NOW);
    const userId = (result as { userId: number }).userId;
    expect(db.select().from(allocations).all()).toEqual([expect.objectContaining({ taskId: task.id, studentId: student.id, graderId: userId })]);
    expect(db.select().from(pendingGraders).get()!.claimedBy).toBe(userId);
  });

  it("refuses unknown, used, expired and revoked invites, and invites whose creator is no longer an admin", async () => {
    expect(await acceptInvite(db, "no-such-token", { fullName: "A Person", password: PW }, NOW)).toEqual({ ok: false, reason: "unknown" });
    const used = invite("used@example.test");
    await acceptInvite(db, used, { fullName: "First Person", password: PW }, NOW);
    expect(await acceptInvite(db, used, { fullName: "Second Person", password: PW }, NOW)).toEqual({ ok: false, reason: "used" });
    const expired = invite("late@example.test");
    expect(await acceptInvite(db, expired, { fullName: "Late Person", password: PW }, new Date(NOW.getTime() + 8 * 24 * 3600 * 1000))).toEqual({ ok: false, reason: "expired" });
    const revoked = invite("revoked@example.test");
    db.update(invites).set({ revokedAt: NOW }).where(eq(invites.tokenHash, sha256(revoked))).run();
    expect(await acceptInvite(db, revoked, { fullName: "Revoked Person", password: PW }, NOW)).toEqual({ ok: false, reason: "revoked" });
    const orphan = invite("orphan@example.test");
    db.update(users).set({ role: "grader" }).where(eq(users.id, admin.id)).run();
    expect(await acceptInvite(db, orphan, { fullName: "Orphan Person", password: PW }, NOW)).toEqual({ ok: false, reason: "revoked" });
  });

  it("refuses a legacy invite without an email, and one whose email is now someone's email or username", async () => {
    const unbound = "legacy-token";
    db.insert(invites).values({ tokenHash: sha256(unbound), role: "grader", boundEmail: null, createdBy: admin.id, createdAt: NOW, expiresAt: new Date(NOW.getTime() + 86_400_000) }).run();
    expect(await acceptInvite(db, unbound, { fullName: "Some One", password: PW }, NOW)).toEqual({ ok: false, reason: "no_email" });
    const token = invite("taken@example.test");
    makeUser(db, "grader", "Taken By Username", "elsewhere@example.test");
    db.update(users).set({ username: "TAKEN@example.test" }).where(eq(users.email, "elsewhere@example.test")).run();
    expect(await acceptInvite(db, token, { fullName: "Some One", password: PW }, NOW)).toEqual({ ok: false, reason: "already_a_user" });
  });

  it("throws DomainError for a weak password or a bad name, creating nothing", async () => {
    const token = invite("weak@example.test");
    await expect(acceptInvite(db, token, { fullName: "Weak Person", password: "short" }, NOW)).rejects.toMatchObject({ code: "weak_password" });
    await expect(acceptInvite(db, token, { fullName: "W", password: PW }, NOW)).rejects.toMatchObject({ code: "invalid_name" });
    await expect(acceptInvite(db, token, { fullName: "Weak Person", password: "my weak@example.test pw" }, NOW)).rejects.toMatchObject({ code: "weak_password" });
    expect(db.select().from(users).where(eq(users.email, "weak@example.test")).get()).toBeUndefined();
  });

  it("fix item 2: a used, expired or held invite is refused before any hash; a client gets 10 tries per 15 min", async () => {
    const used = invite("used@example.test");
    await acceptInvite(db, used, { fullName: "First Person", password: PW }, NOW);
    const before = hashSlots().total;
    expect(await acceptInvite(db, used, { fullName: "Second Person", password: PW, clientKey: "c" }, NOW)).toEqual({ ok: false, reason: "used" });
    const held = invite("held@example.test");
    makeUser(db, "grader", "Holder", "other@example.test");
    db.update(users).set({ username: "held@example.test" }).where(eq(users.email, "other@example.test")).run();
    expect(await acceptInvite(db, held, { fullName: "Some One", password: PW, clientKey: "c" }, NOW)).toEqual({ ok: false, reason: "already_a_user" });
    expect(hashSlots().total).toBe(before);
    for (let i = 0; i < 8; i++) await acceptInvite(db, `nope${i}`, { fullName: "Some One", password: PW, clientKey: "c" }, NOW);
    expect(await acceptInvite(db, "nope", { fullName: "Some One", password: PW, clientKey: "c" }, NOW)).toMatchObject({ ok: false, reason: "rate_limited", retryAfterSec: expect.any(Number) });
  });

  it("two concurrent accepts: exactly one wins, the other gets `used`", async () => {
    const token = invite("race@example.test");
    const results = await Promise.all([acceptInvite(db, token, { fullName: "Racer One", password: PW }, NOW), acceptInvite(db, token, { fullName: "Racer Two", password: PW }, NOW)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, reason: "used" }]);
    expect(db.select().from(users).where(eq(users.email, "race@example.test")).all()).toHaveLength(1);
  });
});
