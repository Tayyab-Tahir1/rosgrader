import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError, type Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { auditLog, courses, grades, students, tasks } from "@/lib/db/schema";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { DEMO_RUBRIC } from "./demo";
import { type GridItem, type Rubric, unitsOf, withDerivedKeys } from "./model";
import { assignToTask, createRubric, editRubric, getVersion, markVersionGraded, publishVersion, saveDraft } from "./repo";
import { applyRescore, planRescore, previewRescore, regradeAnswers } from "./rescore";

const base = (): Rubric => {
  const r = structuredClone(DEMO_RUBRIC);
  r.sections = r.sections.map((s) => ({ ...s, items: s.items.filter((i) => i.type !== "media_block") }));
  return { ...r, status: "draft" };
};
const units = unitsOf(base());
const folder = units.find((u) => u.row === "The package folder is named ias0220_xxxxxx")!;
const spacing = units.find((u) => u.row === "Wheel spacing is 0.35 m")!;

/** Every required unit answered with its first option / some text, plus overrides. */
function answersFor(r: Rubric, overrides: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const u of unitsOf(r)) if (u.required) out[u.key] = u.options.length ? u.options[0].label : "text";
  return { ...out, ...overrides };
}

/** v2 = v1 with the folder penalty raised from −3 to −5. */
function morePenalty(r: Rubric): Rubric {
  const next = structuredClone(r);
  const grid = next.sections[1].items[0] as GridItem;
  const row = grid.rows.find((x) => x.label.startsWith("The package folder"))!;
  row.points = { ...row.points, [grid.columns[1].id]: -2.5, [grid.columns[2].id]: -5 };
  return next;
}

describe("planRescore (pure)", () => {
  it("points-only change: recomputes with the new points and reports the delta", () => {
    const v1 = { ...base(), status: "frozen" as const };
    const v2 = morePenalty(v1);
    const rows = planRescore(v1, v2, [
      { id: 1, answers: answersFor(v1, { [folder.key]: "No" }), points: 3 },
      { id: 2, answers: answersFor(v1, { [folder.key]: "Yes" }), points: 6 },
    ]);
    expect(rows.map((r) => [r.gradeId, r.status, r.oldPoints, r.newPoints, r.delta])).toEqual([
      [1, "ok", 3, 1, -2],
      [2, "unchanged", 6, 6, 0],
    ]);
  });

  it("an answer whose option no longer exists needs a regrade and is skipped", () => {
    const v1 = { ...base(), status: "frozen" as const };
    const v2 = structuredClone(v1);
    const grid = v2.sections[1].items[0] as GridItem;
    const almost = grid.columns[1].id;
    grid.columns = grid.columns.filter((c) => c.id !== almost);
    const [row] = planRescore(v1, v2, [{ id: 7, answers: answersFor(v1, { [folder.key]: "Almost, with slight error" }), points: 4.5 }]);
    expect(row.status).toBe("needs_regrade");
    expect(row.newPoints).toBeNull();
    expect(row.problems.join(" ")).toMatch(/Almost, with slight error/);
  });

  it("a new required question with no answer needs a regrade", () => {
    const v1 = { ...base(), status: "frozen" as const };
    const v2 = withDerivedKeys({
      ...v1,
      sections: [...v1.sections, { id: "s-new", title: "New", items: [{ id: "i-new", type: "single_choice", title: "Launch file works", key: "", keyNorm: "", required: true, options: [{ id: "o", label: "Yes", points: 1 }] }] }],
    });
    const [row] = planRescore(v1, v2, [{ id: 1, answers: answersFor(v1), points: 6 }]);
    expect(row.status).toBe("needs_regrade");
    expect(row.problems.join(" ")).toMatch(/Launch file works/);
  });

  it("carries answers only between keys identical by keyNorm (whitespace-only title changes are fine)", () => {
    const v1 = { ...base(), status: "frozen" as const };
    const v2 = structuredClone(v1);
    v2.sections[1].items[0].title = "Criterion  1.\\tPackage   structure".replace("\\t", "\t");
    const renamed = withDerivedKeys(v2);
    const [row] = planRescore(v1, renamed, [{ id: 1, answers: answersFor(v1, { [folder.key]: "No" }), points: 3 }]);
    expect(row.status).toBe("unchanged");
    expect(Object.keys(row.answers)).toContain(`Criterion  1.\tPackage   structure [${folder.row}]`);

    const retitled = structuredClone(v1);
    retitled.sections[1].items[0].title = "Criterion 1. Structure";
    const [again] = planRescore(v1, withDerivedKeys(retitled), [{ id: 1, answers: answersFor(v1), points: 6 }]);
    expect(again.status).toBe("needs_regrade");
  });
});

describe("regradeAnswers (pure, S51)", () => {
  it("carries answers to unchanged questions and drops those that are not options any more", () => {
    const v1 = { ...base(), status: "frozen" as const };
    const v2 = structuredClone(v1);
    const grid = v2.sections[1].items[0] as GridItem;
    const almost = grid.columns[1].id;
    grid.columns = grid.columns.filter((c) => c.id !== almost);
    const given = answersFor(v1, { [folder.key]: "Almost, with slight error", [spacing.key]: "Yes" });
    const out = regradeAnswers(v1, v2, given);
    expect(Object.hasOwn(out, folder.key)).toBe(false);
    expect(out[spacing.key]).toBe("Yes");
    // a retitled question starts empty on the new version
    const retitled = withDerivedKeys({ ...v1, sections: v1.sections.map((x, i) => (i === 1 ? { ...x, items: x.items.map((it) => ({ ...it, title: `${it.title} (fixed)` })) } : x)) });
    expect(Object.keys(regradeAnswers(v1, retitled, given)).some((k) => k.includes("(fixed)"))).toBe(false);
  });
});

describe("previewRescore / applyRescore", () => {
  let db: Db;
  let admin: Actor;
  let grader: Actor;
  let courseId: number;
  let taskId: number;

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    admin = { id: insertUser(db, "admin", { fullName: "Admin One" }).id, role: "admin" };
    grader = { id: insertUser(db, "grader", { fullName: "Grader Beta" }).id, role: "grader" };
    courseId = db.insert(courses).values({ moodleCourseId: 37892, name: "IAS0220 (synthetic)", createdAt: new Date() }).returning().get().id;
    taskId = db.insert(tasks).values({ courseId, slug: "task-3-1", title: "Task 3.1", createdAt: new Date() }).returning().get().id;
  });

  /** v1 published and graded twice, then v2 (penalty −5) published and assigned. */
  function setup() {
    const { rubricId, versionId: v1 } = createRubric(db, admin, { title: "Sheet", taskId, content: base() });
    publishVersion(db, admin, v1);
    assignToTask(db, admin, v1, taskId);
    const content = getVersion(db, admin, v1);
    const grade = (name: string, folderAnswer: string, points: number) => {
      const s = db.insert(students).values({ fullName: name, createdAt: new Date() }).returning().get();
      return db
        .insert(grades)
        .values({ taskId, studentId: s.id, graderId: grader.id, answers: answersFor(content, { [folder.key]: folderAnswer }), points, rubricVersionId: v1, commentStudent: "c", createdAt: new Date(), updatedAt: new Date() })
        .returning()
        .get().id;
    };
    const g1 = grade("Synthetic Student A", "No", 3);
    const g2 = grade("Synthetic Student B", "Yes", 6);
    markVersionGraded(db, v1);
    const { versionId: v2 } = editRubric(db, admin, rubricId);
    saveDraft(db, admin, v2, morePenalty(getVersion(db, admin, v2)));
    publishVersion(db, admin, v2);
    assignToTask(db, admin, v2, taskId);
    return { v1, v2, g1, g2 };
  }

  it("previews per-student old/new scores with names", () => {
    const { v2 } = setup();
    const p = previewRescore(db, admin, { taskId, versionId: v2 });
    expect(p.rows.map((r) => [r.studentName, r.graderName, r.fromVersion, r.oldPoints, r.newPoints, r.delta, r.status])).toEqual([
      ["Synthetic Student A", "Grader Beta", 1, 3, 1, -2, "ok"],
      ["Synthetic Student B", "Grader Beta", 1, 6, 6, 0, "unchanged"],
    ]);
  });

  it("leaves the grades the reviewer accepted on their own version alone (S51) and counts them", () => {
    const { v1, v2, g1, g2 } = setup();
    db.update(grades).set({ olderSheet: "accepted" }).where(eq(grades.id, g1)).run();
    const p = previewRescore(db, admin, { taskId, versionId: v2 });
    expect(p.accepted).toBe(1);
    expect(p.rows.map((r) => r.gradeId)).toEqual([g2]);
    expect(applyRescore(db, admin, { taskId, versionId: v2 })).toMatchObject({ applied: 1 });
    expect(db.select().from(grades).where(eq(grades.id, g1)).get()).toMatchObject({ rubricVersionId: v1, olderSheet: "accepted", points: 3 });
    expect(db.select().from(grades).where(eq(grades.id, g2)).get()).toMatchObject({ rubricVersionId: v2, olderSheet: null });
  });

  it("applies in one transaction: new version and score, history row with the old score, audit, idempotent", () => {
    const { v1, v2, g1, g2 } = setup();
    expect(applyRescore(db, admin, { taskId, versionId: v2 })).toEqual({ applied: 2, changed: 1, skipped: 0 });
    const current = db.select().from(grades).where(and(eq(grades.taskId, taskId), eq(grades.isCurrent, true))).all();
    expect(current.map((g) => [g.id, g.rubricVersionId, g.points])).toEqual([
      [g1, v2, 1],
      [g2, v2, 6],
    ]);
    const history = db.select().from(grades).where(eq(grades.isCurrent, false)).all();
    expect(history.map((g) => [g.rubricVersionId, g.points, g.commentStudent])).toEqual([
      [v1, 3, "c"],
      [v1, 6, "c"],
    ]);
    const audits = db.select().from(auditLog).where(eq(auditLog.action, "grade.rescore")).all();
    expect(audits.map((a) => a.meta)).toContainEqual(expect.objectContaining({ gradeId: g1, fromVersionId: v1, toVersionId: v2, oldPoints: 3, newPoints: 1 }));
    expect(getVersion(db, admin, v1).status).toBe("frozen");
    expect(getVersion(db, admin, v2).status).toBe("frozen");
    // Re-applying finds nothing left on an older version.
    expect(applyRescore(db, admin, { taskId, versionId: v2 })).toEqual({ applied: 0, changed: 0, skipped: 0 });
    expect(db.select().from(grades).all()).toHaveLength(4);
  });

  it("skips grades that need a regrade and leaves them untouched", () => {
    const { v1, v2, g1 } = setup();
    db.update(grades).set({ answers: { [folder.key]: "Maybe" } }).where(eq(grades.id, g1)).run();
    expect(applyRescore(db, admin, { taskId, versionId: v2 })).toEqual({ applied: 1, changed: 0, skipped: 1 });
    expect(db.select().from(grades).where(eq(grades.id, g1)).get()).toMatchObject({ rubricVersionId: v1, points: 3, isCurrent: true });
  });

  it("refuses archived courses, drafts, versions not assigned to the task, and non-admins", () => {
    const { v2 } = setup();
    expect(() => applyRescore(db, grader, { taskId, versionId: v2 })).toThrow(AccessDeniedError);
    const { versionId: draft } = createRubric(db, admin, { title: "Draft", content: base() });
    expect(() => previewRescore(db, admin, { taskId, versionId: draft })).toThrow(/Assign this version to the task/);
    db.update(courses).set({ status: "archived" }).where(eq(courses.id, courseId)).run();
    expect(() => applyRescore(db, admin, { taskId, versionId: v2 })).toThrow(/archived/);
  });

  it("keeps spacing answers keyed exactly as the new version's keys", () => {
    const { v2, g1 } = setup();
    applyRescore(db, admin, { taskId, versionId: v2 });
    const answers = db.select().from(grades).where(eq(grades.id, g1)).get()!.answers;
    expect(Object.keys(answers)).toContain(spacing.key);
  });
});
