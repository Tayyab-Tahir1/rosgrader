import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { appSettings, auditLog, courses, grades, rubricVersions, students, tasks } from "@/lib/db/schema";
import { feedbackHashOf } from "@/lib/review/state";
import { bonusSheet } from "@/lib/rubrics/bonus-fixture";
import { unitsOf } from "@/lib/rubrics/model";
import { assignToTask, createRubric, publishVersion } from "@/lib/rubrics/repo";
import { scoreRubric } from "@/lib/rubrics/scoring";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { COMMENTS_RECOVERED_KEY, recoverStudentComments } from "./comment-recovery";
import { loadScoreParts, loadScores, scoreKey } from "./repo";

describe("S53: grades on a sheet whose comment field had no role", () => {
  let db: Db;
  let admin: Actor;
  let taskId: number;
  let versionId: number;
  const sheet = bonusSheet();
  const units = unitsOf(sheet);
  const commentKey = units.find((u) => u.role === "student_comment")!.key;
  const answered = (comment: string, bonus = "Yes") => {
    const a: Record<string, string> = {};
    for (const u of units) if (u.options.length) a[u.key] = u.title.startsWith("[Bonus]") ? bonus : u.options[0].label;
    a[commentKey] = comment;
    return a;
  };

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    admin = { id: insertUser(db, "admin", { fullName: "Admin One" }).id, role: "admin" };
    const courseId = db.insert(courses).values({ moodleCourseId: 37892, name: "IAS0220 (synthetic)", createdAt: new Date() }).returning().get().id;
    taskId = db.insert(tasks).values({ courseId, slug: "task-9-9", title: "Task 9.9", maxGrade: 100, createdAt: new Date() }).returning().get().id;
    versionId = createRubric(db, admin, { title: "Sheet", taskId, content: { ...sheet, status: "draft" } }).versionId;
    publishVersion(db, admin, versionId);
    assignToTask(db, admin, versionId, taskId);
    // the database was opened (and the recovery recorded as done) before these grades: run it again as on the upgrade
    db.delete(appSettings).where(eq(appSettings.key, COMMENTS_RECOVERED_KEY)).run();
  });

  function grade(name: string, answers: Record<string, string>, review: Partial<typeof grades.$inferInsert> = {}) {
    const studentId = db.insert(students).values({ fullName: name, createdAt: new Date() }).returning().get().id;
    const points = scoreRubric(sheet, answers).points;
    const row = db
      .insert(grades)
      .values({ taskId, studentId, graderId: admin.id, answers, points, rubricVersionId: versionId, commentStudent: null, createdAt: new Date(), updatedAt: new Date(), ...review })
      .returning()
      .get();
    return row;
  }

  it("copies the written comment into the grade, keeps an approval of the comment-less text, and runs once", () => {
    const plain = grade("Synthetic Student A", answered("Missing the launch file (−10)."));
    const empty = grade("Synthetic Student B", answered("  "));
    const approvedScore = () => loadScores(db, [taskId]).get(scoreKey(taskId, approved.studentId))!;
    const approved = grade("Synthetic Student C", answered("Well done."), { reviewStatus: "approved", approvedFinal: 100 });
    db.update(grades).set({ approvedFeedbackHash: feedbackHashOf(null, approvedScore()) }).where(eq(grades.id, approved.id)).run();

    expect(recoverStudentComments(db)).toBe(2);
    const row = (id: number) => db.select().from(grades).where(eq(grades.id, id)).get()!;
    expect(row(plain.id).commentStudent).toBe("Missing the launch file (−10).");
    expect(row(empty.id).commentStudent).toBeNull();
    expect(row(approved.id)).toMatchObject({ commentStudent: "Well done.", reviewStatus: "approved", approvedFeedbackHash: feedbackHashOf("Well done.", approvedScore()) });
    expect(db.select().from(auditLog).where(eq(auditLog.action, "grades.comments_recovered")).get()?.meta).toMatchObject({ grades: 2, approvalsKept: 1 });

    db.update(grades).set({ commentStudent: null }).where(eq(grades.id, plain.id)).run();
    expect(recoverStudentComments(db)).toBe(0);
    expect(row(plain.id).commentStudent).toBeNull();
  });

  it("an approval of some other text is not touched (it goes back to the reviewer as changed)", () => {
    const g = grade("Synthetic Student D", answered("Late plot."), { reviewStatus: "approved", approvedFinal: 90, approvedFeedbackHash: "something-else" });
    recoverStudentComments(db);
    expect(db.select().from(grades).where(eq(grades.id, g.id)).get()).toMatchObject({ commentStudent: "Late plot.", approvedFeedbackHash: "something-else" });
  });

  it("a superseded grade gets its comment but no approval change; an unreadable sheet is left alone and named in the audit", () => {
    const old = grade("Synthetic Student G", answered("First try."), { isCurrent: false, reviewStatus: "approved", approvedFeedbackHash: "h" });
    expect(recoverStudentComments(db)).toBe(1);
    expect(db.select().from(grades).where(eq(grades.id, old.id)).get()).toMatchObject({ commentStudent: "First try.", approvedFeedbackHash: "h" });

    db.delete(appSettings).where(eq(appSettings.key, COMMENTS_RECOVERED_KEY)).run();
    db.update(grades).set({ commentStudent: null }).where(eq(grades.id, old.id)).run();
    db.update(rubricVersions).set({ content: { not: "a rubric" } }).where(eq(rubricVersions.id, versionId)).run();
    expect(recoverStudentComments(db)).toBe(0);
    expect(db.select().from(grades).where(eq(grades.id, old.id)).get()?.commentStudent).toBeNull();
    const entries = db.select().from(auditLog).where(eq(auditLog.action, "grades.comments_recovered")).all();
    expect(entries.at(-1)?.meta).toMatchObject({ grades: 0, unreadableVersions: [versionId] });
  });

  it("loadScoreParts splits each current grade on a bonus sheet into compulsory and bonus", () => {
    const g = grade("Synthetic Student E", answered("ok"));
    const none = grade("Synthetic Student F", answered("ok", "No"));
    const parts = loadScoreParts(db, [taskId]);
    expect(parts.get(scoreKey(taskId, g.studentId))).toEqual({ compulsory: { points: 100, max: 100 }, bonus: { points: 10, max: 10 } });
    expect(parts.get(scoreKey(taskId, none.studentId))?.bonus.points).toBe(0);
    expect(loadScores(db, [taskId]).get(scoreKey(taskId, g.studentId))).toMatchObject({ rubricScore: 110, final: 100, cappedAtMax: true });
    expect(loadScoreParts(db, [])).toEqual(new Map());
  });
});
