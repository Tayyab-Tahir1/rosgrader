import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { auditLog, graderEmailLinks, graderLinkSuggestions, sheetGradings, users } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";
import { addGraderLink } from "./links";
import { confirmLinkSuggestion, dismissLinkSuggestion, listLinkSuggestions, noteAccountEmail } from "./suggestions";
import { responsesWorld } from "./testing/world";

/** S26b: a first sign-in whose email nobody vouched for only suggests a link; the admin confirms or dismisses it. */
describe("grader link suggestions", () => {
  let db: Db;
  let w: ReturnType<typeof responsesWorld>;
  const EMAIL = "c.alias@example.test";

  const labelRow = (label: string, studentId: number) =>
    db
      .insert(sheetGradings)
      .values({ taskId: w.t1.id, studentId, graderLabel: label, gradedAt: w.now, answers: {}, source: "upload", sourceRef: "upload", rowKey: `l${studentId}${label}`, importedAt: w.now, updatedAt: w.now })
      .returning()
      .get().id;
  const rowsOf = () => db.select({ label: sheetGradings.graderLabel, user: sheetGradings.graderUserId }).from(sheetGradings).all();
  const actions = () => db.select({ action: auditLog.action, actorId: auditLog.actorId }).from(auditLog).all();
  const suggest = (vouched: boolean) => db.transaction((tx) => noteAccountEmail(tx, w.charlie.id, EMAIL, vouched, w.now));

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    w = responsesWorld(db);
    db.update(users).set({ email: EMAIL, emailVouched: false }).where(eq(users.id, w.charlie.id)).run();
    labelRow("C.Alias@example.test", w.s1.id);
    labelRow(EMAIL, w.s2.id);
    labelRow("someone.else@example.test", w.s3.id);
  });

  it("a vouched email attaches its rows at once; an unvouched one only records a suggestion", () => {
    suggest(false);
    expect(rowsOf().filter((r) => r.user !== null)).toEqual([]);
    expect(listLinkSuggestions(db, w.admin)).toEqual([{ id: expect.any(Number), email: EMAIL, user: "Grader Charlie", username: w.charlie.username, rows: 2 }]);
    suggest(true);
    expect(rowsOf().filter((r) => r.user === w.charlie.id)).toHaveLength(2);
  });

  it("confirming links the email to the account and attaches the rows (audited by the admin)", () => {
    suggest(false);
    const [s] = listLinkSuggestions(db, w.admin);
    confirmLinkSuggestion(db, w.admin, s.id, w.now);
    expect(rowsOf().filter((r) => r.user === w.charlie.id)).toHaveLength(2);
    expect(rowsOf().find((r) => r.label === "someone.else@example.test")?.user).toBeNull();
    expect(db.select().from(graderEmailLinks).all()).toEqual([expect.objectContaining({ email: EMAIL, userId: w.charlie.id })]);
    expect(db.select().from(graderLinkSuggestions).get()).toMatchObject({ resolution: "linked", resolvedBy: w.admin.id });
    expect(actions()).toEqual(expect.arrayContaining([{ action: "history.link_suggestion_confirmed", actorId: w.admin.id }, { action: "history.sheet_rows_attached", actorId: w.admin.id }]));
    expect(listLinkSuggestions(db, w.admin)).toEqual([]);
    expect(() => confirmLinkSuggestion(db, w.admin, s.id, w.now)).toThrow(/not found/);
  });

  it("dismissing attaches nothing and makes no link (audited)", () => {
    suggest(false);
    const [s] = listLinkSuggestions(db, w.admin);
    dismissLinkSuggestion(db, w.admin, s.id, w.now);
    expect(rowsOf().filter((r) => r.user !== null)).toEqual([]);
    expect(db.select().from(graderEmailLinks).all()).toEqual([]);
    expect(db.select().from(graderLinkSuggestions).get()).toMatchObject({ resolution: "dismissed", resolvedBy: w.admin.id });
    expect(actions()).toEqual(expect.arrayContaining([{ action: "history.link_suggestion_dismissed", actorId: w.admin.id }]));
    expect(listLinkSuggestions(db, w.admin)).toEqual([]);
  });

  it("Link refuses when the email is already linked (to someone else, by the admin's “This is…”)", () => {
    suggest(false);
    const [s] = listLinkSuggestions(db, w.admin);
    addGraderLink(db, w.admin, { email: EMAIL, target: { kind: "user", userId: w.bravo.id } }, w.now);
    expect(() => confirmLinkSuggestion(db, w.admin, s.id, w.now)).toThrow(/already linked/);
    expect(db.select().from(graderEmailLinks).all()).toEqual([expect.objectContaining({ email: EMAIL, userId: w.bravo.id })]);
    expect(rowsOf().filter((r) => r.user === w.charlie.id)).toEqual([]);
  });

  it("admins only; a deactivated account cannot be confirmed", () => {
    suggest(false);
    const [s] = listLinkSuggestions(db, w.admin);
    const grader = { id: w.alpha.id, role: "grader" as const };
    expect(() => listLinkSuggestions(db, grader)).toThrow(AccessDeniedError);
    expect(() => confirmLinkSuggestion(db, grader, s.id, w.now)).toThrow(AccessDeniedError);
    expect(() => dismissLinkSuggestion(db, grader, s.id, w.now)).toThrow(AccessDeniedError);
    db.update(users).set({ active: false }).where(eq(users.id, w.charlie.id)).run();
    expect(() => confirmLinkSuggestion(db, w.admin, s.id, w.now)).toThrow(/deactivated/);
    expect(rowsOf().filter((r) => r.user !== null)).toEqual([]);
  });
});
