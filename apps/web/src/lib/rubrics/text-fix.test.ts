import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError, type Actor } from "@/lib/auth/types";
import { autoAnswersFor } from "@/lib/checker-client/auto-answers";
import type { CheckerReport } from "@/lib/checker-client/report";
import type { Db } from "@/lib/db/db";
import { auditLog, courses, gradeDrafts, grades, rubricVersions, students, tasks } from "@/lib/db/schema";
import { sheetUnits } from "@/lib/grades/save";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { DEMO_RUBRIC } from "./demo";
import { type ChoiceItem, type GridItem, type Rubric, unitsOf } from "./model";
import { assignToTask, createRubric, getVersion, markVersionGraded, publishVersion } from "./repo";
import { scoreRubric } from "./scoring";
import { fixVersionText, gradesOnVersion, planTextFix, relabelAnswers, STALE_WORDING, TextFixError } from "./text-fix";

const base = (): Rubric => {
  const r = structuredClone(DEMO_RUBRIC);
  r.sections = r.sections.map((s) => ({ ...s, items: s.items.filter((i) => i.type !== "media_block") }));
  return { ...r, status: "published" };
};
const gridOf = (r: Rubric) => r.sections[1].items[0] as GridItem;
const choiceOf = (r: Rubric) => r.sections.flatMap((s) => s.items).find((i): i is ChoiceItem => (i.type === "single_choice" || i.type === "dropdown") && !i.role)!;

describe("planTextFix (pure)", () => {
  it("takes new titles, descriptions and labels; keys stay; relabelled options remember the old label", () => {
    const cur = base();
    const edit = structuredClone(cur);
    edit.sections[0].title = "Section with a fixed typo";
    const grid = gridOf(edit);
    grid.title = `${grid.title} (fixed)`;
    grid.rows[0].label = `${grid.rows[0].label} (fixed)`;
    const before = grid.columns[1].label;
    grid.columns[1].label = "Almost, with a slight error";
    const plan = planTextFix(cur, edit);
    expect(plan.changes.map((c) => c.after)).toEqual(["Section with a fixed typo", grid.title, "Almost, with a slight error", grid.rows[0].label]);
    const fixed = gridOf(plan.content);
    expect(fixed.rows.map((r) => r.key)).toEqual(gridOf(cur).rows.map((r) => r.key));
    expect(fixed.columns[1]).toMatchObject({ label: "Almost, with a slight error", formerLabels: [before] });
    expect([...plan.relabels.keys()]).toEqual(fixed.rows.map((r) => r.key));
    expect(plan.relabels.get(fixed.rows[0].key)?.get(before)).toBe("Almost, with a slight error");
  });

  it("refuses anything but wording: points, options, questions, required", () => {
    const cases: ((r: Rubric) => void)[] = [
      (r) => (gridOf(r).rows[0].points = { ...gridOf(r).rows[0].points, [gridOf(r).columns[0].id]: 99 }),
      (r) => gridOf(r).columns.pop(),
      (r) => r.sections[1].items.pop(),
      (r) => (gridOf(r).rows[0].required = !gridOf(r).rows[0].required),
      (r) => (choiceOf(r).options[0].points = 42),
      (r) => r.sections.reverse(),
    ];
    for (const change of cases) {
      const edit = structuredClone(base());
      change(edit);
      expect(() => planTextFix(base(), edit)).toThrow(TextFixError);
    }
  });

  it("refuses two columns with the same label, and relabelling an identity list", () => {
    const edit = base();
    gridOf(edit).columns[1].label = gridOf(edit).columns[0].label;
    expect(() => planTextFix(base(), edit)).toThrow(/two columns with the same label/);
    const twice = base();
    choiceOf(twice).options[1].label = `${choiceOf(twice).options[0].label} `;
    expect(() => planTextFix(base(), twice)).toThrow(/two options with the same label/);
    const withRole = base();
    const role: ChoiceItem = { id: "i-who", type: "dropdown", title: "Grader", key: "Grader", keyNorm: "Grader", required: true, role: "grader_code", options: [{ id: "o1", label: "Ann", points: 0 }] };
    withRole.sections[0].items.push(role);
    const edited = structuredClone(withRole);
    (edited.sections[0].items.at(-1) as ChoiceItem).options[0].label = "Anne";
    expect(() => planTextFix(withRole, edited)).toThrow(/grader or student codes/);
  });

  it("relabelAnswers swaps single and multiple answers, keeps everything else, and says when nothing changed", () => {
    const relabels = new Map([["Q [r]", new Map([["Yse", "Yes"]])]]);
    expect(relabelAnswers({ "Q [r]": "Yse", other: "Yse", multi: ["Yse"] }, relabels)).toEqual({ answers: { "Q [r]": "Yes", other: "Yse", multi: ["Yse"] }, changed: true });
    expect(relabelAnswers({ "Q [r]": ["Yse", "No"] }, relabels).answers).toEqual({ "Q [r]": ["Yes", "No"] });
    const same = { "Q [r]": "No" };
    expect(relabelAnswers(same, relabels)).toEqual({ answers: same, changed: false });
  });
});

describe("fixVersionText", () => {
  let db: Db;
  let admin: Actor;
  let taskId: number;

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    admin = { id: insertUser(db, "admin", { fullName: "Admin One" }).id, role: "admin" };
    const courseId = db.insert(courses).values({ moodleCourseId: 37892, name: "IAS0220 (synthetic)", createdAt: new Date() }).returning().get().id;
    taskId = db.insert(tasks).values({ courseId, slug: "task-3-1", title: "Task 3.1", createdAt: new Date() }).returning().get().id;
  });

  const opened = (id: number) => db.select().from(rubricVersions).where(eq(rubricVersions.id, id)).get()!.updatedAt;

  /** v1 published, assigned and graded once (the folder row answered with the column that gets fixed), plus a draft. */
  function graded() {
    const { versionId } = createRubric(db, admin, { title: "Sheet", taskId, content: { ...base(), status: "draft" } });
    publishVersion(db, admin, versionId);
    assignToTask(db, admin, versionId, taskId);
    const v1 = getVersion(db, admin, versionId);
    const grid = gridOf(v1);
    const almost = grid.columns[1].label;
    const answers: Record<string, string> = {};
    for (const u of unitsOf(v1)) if (u.required) answers[u.key] = u.options.length ? u.options[0].label : "text";
    answers[grid.rows[0].key] = almost;
    const student = db.insert(students).values({ fullName: "Synthetic Student A", createdAt: new Date() }).returning().get();
    const points = scoreRubric(v1, answers).points;
    const gradeId = db
      .insert(grades)
      .values({ taskId, studentId: student.id, graderId: admin.id, answers, autoAnswers: { [grid.rows[0].key]: almost }, points, rubricVersionId: versionId, createdAt: new Date(), updatedAt: new Date() })
      .returning()
      .get().id;
    db.insert(gradeDrafts).values({ taskId, studentId: student.id, graderId: admin.id, answers: { [grid.rows[0].key]: almost }, updatedAt: new Date() }).run();
    markVersionGraded(db, versionId);
    return { versionId, v1, almost, gradeId, points, rowKey: grid.rows[0].key };
  }

  it("fixes a frozen version in place: same version, answers relabelled, scores unchanged, audited", () => {
    const { versionId, v1, almost, gradeId, points, rowKey } = graded();
    const edit = structuredClone(v1);
    gridOf(edit).columns[1].label = "Almost, with a slight error";
    gridOf(edit).title = `${gridOf(edit).title} (fixed)`;
    const out = fixVersionText(db, admin, versionId, edit, opened(versionId));
    expect(out).toMatchObject({ gradesUpdated: 1, draftsUpdated: 1 });
    expect(out.changes).toHaveLength(2);
    const row = db.select().from(rubricVersions).where(eq(rubricVersions.id, versionId)).get()!;
    expect(row).toMatchObject({ version: 1, status: "frozen" });
    const after = getVersion(db, admin, versionId);
    expect(gridOf(after).rows[0].key).toBe(rowKey);
    const g = db.select().from(grades).where(eq(grades.id, gradeId)).get()!;
    expect(g.answers[rowKey]).toBe("Almost, with a slight error");
    expect(g.autoAnswers?.[rowKey]).toBe("Almost, with a slight error");
    expect(scoreRubric(after, g.answers).points).toBe(points);
    expect((db.select().from(gradeDrafts).get()!.answers as Record<string, string>)[rowKey]).toBe("Almost, with a slight error");
    const entry = db.select().from(auditLog).where(eq(auditLog.action, "rubric.text_fix")).get();
    expect(entry?.meta).toMatchObject({ version: 1, gradesUpdated: 1, draftsUpdated: 1, changes: expect.arrayContaining([{ where: expect.stringContaining("column 2"), before: almost, after: "Almost, with a slight error" }]) });
    expect(gradesOnVersion(db, versionId)).toBe(1);
  });

  it("the checker's old wording still pre-selects the fixed option", () => {
    const { versionId, v1, almost, rowKey } = graded();
    const edit = structuredClone(v1);
    gridOf(edit).columns[1].label = "Almost, with a slight error";
    fixVersionText(db, admin, versionId, edit, opened(versionId));
    const units = unitsOf(getVersion(db, admin, versionId));
    const norm = units.find((u) => u.key === rowKey)!.keyNorm;
    const report = { checks: [], rubric: [{ row_key: rowKey, row_key_norm: norm, answer: almost, confidence: 0.9, basis: "auto", check_ids: [] }] } as unknown as CheckerReport;
    expect(autoAnswersFor(report, sheetUnits(units)).byKey[rowKey]?.answer).toBe("Almost, with a slight error");
  });

  it("nothing changed: nothing written; drafts, structure changes and other people are refused", () => {
    const { versionId, v1 } = graded();
    expect(fixVersionText(db, admin, versionId, v1, opened(versionId))).toEqual({ changes: [], gradesUpdated: 0, draftsUpdated: 0 });
    expect(db.select().from(auditLog).where(eq(auditLog.action, "rubric.text_fix")).all()).toHaveLength(0);
    const edit = structuredClone(v1);
    gridOf(edit).columns.pop();
    expect(() => fixVersionText(db, admin, versionId, edit, opened(versionId))).toThrow(TextFixError);
    const empty = structuredClone(v1);
    gridOf(empty).columns[0].label = "";
    expect(() => fixVersionText(db, admin, versionId, empty, opened(versionId))).toThrow(/Cannot save/);
    const grader: Actor = { id: insertUser(db, "grader", { fullName: "Grader" }).id, role: "grader" };
    expect(() => fixVersionText(db, grader, versionId, v1, opened(versionId))).toThrow(AccessDeniedError);
    const draft = createRubric(db, admin, { title: "Draft", content: { ...base(), status: "draft" } }).versionId;
    expect(() => fixVersionText(db, admin, draft, getVersion(db, admin, draft), opened(draft))).toThrow(/still a draft/);
  });

  it("a page opened before another fix is refused instead of reverting it", () => {
    const { versionId, v1 } = graded();
    const seen = opened(versionId);
    const first = structuredClone(v1);
    gridOf(first).columns[1].label = "Almost, with a slight error";
    fixVersionText(db, admin, versionId, first, seen, new Date(seen.getTime() + 1000));
    const stale = structuredClone(v1);
    stale.title = "Another fix from an old page";
    expect(() => fixVersionText(db, admin, versionId, stale, seen)).toThrow(STALE_WORDING);
    expect(gridOf(getVersion(db, admin, versionId)).columns[1].label).toBe("Almost, with a slight error");
  });

  it("an archived course's grades stay as they were", () => {
    const { versionId, v1 } = graded();
    db.update(courses).set({ status: "archived" }).run();
    const edit = structuredClone(v1);
    gridOf(edit).columns[1].label = "Almost, with a slight error";
    expect(() => fixVersionText(db, admin, versionId, edit, opened(versionId))).toThrow(/archived/i);
    expect(gridOf(getVersion(db, admin, versionId)).columns[1].label).not.toBe("Almost, with a slight error");
  });
});
