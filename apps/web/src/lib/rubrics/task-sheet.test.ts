import { readFileSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError, type Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { auditLog, courses, rubricVersions, rubrics, taskRubric, tasks } from "@/lib/db/schema";
import { parseForm } from "@/lib/google/form-parser";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { rubricFromGoogleForm } from "./import-google";
import type { GridItem, Rubric } from "./model";
import { editRubric, getTaskRubricVersionId, getVersion, saveDraft } from "./repo";
import { editorTaskFor, lastLoadAttemptsQuery, type LoadedForm, loadSheetForTask, recordLoadFailure, sheetStatusOf, taskSheetStatuses, updateFromLink, putVersionInUse } from "./task-sheet";

const ROOT = path.resolve(process.cwd(), "../..");
const fixture = (name: string) => JSON.parse(readFileSync(path.join(ROOT, "fixtures/forms", `${name}.json`), "utf8"));
const URL_OF = (name: string) => `https://docs.google.com/forms/d/e/${fixture(name).formId}/viewform`;

function loaded(name = "task-2", edit?: (r: Rubric) => void): LoadedForm {
  const form = parseForm(fixture(name).fbPublicLoadData);
  const { rubric, warnings } = rubricFromGoogleForm(form);
  edit?.(rubric);
  return { rubric, formId: form.formId, weightsApplied: false, warnings };
}

const firstGrid = (r: Rubric) => r.sections.flatMap((s) => s.items).find((i): i is GridItem => i.type === "grid")!;

describe("grading sheets in one step", () => {
  let db: Db;
  let admin: Actor;
  let courseId: number;
  let taskId: number;
  let otherTaskId: number;

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    admin = { id: insertUser(db, "admin").id, role: "admin" };
    courseId = db.insert(courses).values({ moodleCourseId: 37892, name: "IAS0220 (synthetic)", createdAt: new Date() }).returning().get().id;
    taskId = db.insert(tasks).values({ courseId, slug: "task-2", title: "Task 2", createdAt: new Date() }).returning().get().id;
    otherTaskId = db.insert(tasks).values({ courseId, slug: "task-2b", title: "Task 2 (resit)", createdAt: new Date() }).returning().get().id;
  });

  const actions = () => db.select().from(auditLog).all().map((a) => a.action);

  describe("Load sheet", () => {
    it("goes form → published → assigned in one step, saves the link and is audited", () => {
      const out = loadSheetForTask(db, admin, { taskId, formUrl: URL_OF("task-2"), form: loaded() });
      expect(out).toMatchObject({ kind: "loaded", version: 1, pointsMissing: true });
      expect(getTaskRubricVersionId(db, taskId)).toBe(out.kind === "loaded" ? out.versionId : -1);
      expect(getVersion(db, admin, getTaskRubricVersionId(db, taskId)!).status).toBe("published");
      expect(db.select().from(tasks).where(eq(tasks.id, taskId)).get()?.formUrl).toBe(URL_OF("task-2"));
      expect(actions()).toEqual(expect.arrayContaining(["task.mapping", "rubric.create", "rubric.publish", "rubric.assign", "rubric.load_sheet"]));
    });

    it("with points from the Numeric tab nothing is missing", () => {
      const form = loaded("task-2", (r) => {
        const g = firstGrid(r);
        g.rows[0].points = { [g.columns[0].id]: 1 };
      });
      expect(loadSheetForTask(db, admin, { taskId, formUrl: URL_OF("task-2"), form: { ...form, weightsApplied: true } })).toMatchObject({ pointsMissing: false });
    });

    it("rolls everything back when a step is refused — no draft, version or link left behind", () => {
      db.update(courses).set({ status: "archived" }).where(eq(courses.id, courseId)).run();
      expect(() => loadSheetForTask(db, admin, { taskId, formUrl: URL_OF("task-2"), form: loaded() })).toThrow(/archived/);
      expect(db.select().from(rubrics).all()).toEqual([]);
      expect(db.select().from(rubricVersions).all()).toEqual([]);
      expect(db.select().from(taskRubric).all()).toEqual([]);
      expect(db.select().from(tasks).where(eq(tasks.id, taskId)).get()?.formUrl).toBeNull();
      expect(actions()).toEqual([]);
    });

    it("a sheet that fails the publish checks is rolled back too", () => {
      const empty = loaded("task-2", (r) => {
        r.sections = [{ id: "s-0", title: "Empty", items: [] }];
      });
      expect(() => loadSheetForTask(db, admin, { taskId, formUrl: URL_OF("task-2"), form: empty })).toThrow(/Cannot publish/);
      expect(db.select().from(rubricVersions).all()).toEqual([]);
    });

    it("Load on a task whose sheet comes from the same form never switches it: it offers the new version", () => {
      const first = loadSheetForTask(db, admin, { taskId, formUrl: URL_OF("task-2"), form: loaded() });
      const v1 = first.kind === "loaded" ? first.versionId : -1;
      expect(loadSheetForTask(db, admin, { taskId, formUrl: URL_OF("task-2"), form: loaded() })).toEqual({ kind: "unchanged" });
      const changed = loadSheetForTask(db, admin, { taskId, formUrl: URL_OF("task-2"), form: loaded("task-2", (r) => void (firstGrid(r).title = "Renamed")) });
      expect(changed).toMatchObject({ kind: "new_version", version: 2, diff: { renamed: [expect.stringMatching(/→ “Renamed”/)] } });
      expect(getTaskRubricVersionId(db, taskId)).toBe(v1);
    });

    it("an edited draft makes Load ask; “keep” never changes what graders use, “replace” only prepares a version", () => {
      const first = loadSheetForTask(db, admin, { taskId, formUrl: URL_OF("task-2"), form: loaded() });
      const v1 = first.kind === "loaded" ? first.versionId : -1;
      const { versionId: draftId } = editRubric(db, admin, Number(getVersion(db, admin, v1).id));
      const draft = getVersion(db, admin, draftId);
      draft.description = "Work in progress";
      saveDraft(db, admin, draftId, draft);
      const changed = () => loaded("task-2", (r) => void (firstGrid(r).title = "Renamed"));
      expect(loadSheetForTask(db, admin, { taskId, formUrl: URL_OF("task-2"), form: changed() })).toMatchObject({ kind: "edited_draft", versionId: draftId });
      expect(loadSheetForTask(db, admin, { taskId, formUrl: URL_OF("task-2"), form: changed(), onEditedDraft: "keep" })).toEqual({ kind: "kept" });
      expect(getTaskRubricVersionId(db, taskId)).toBe(v1);
      expect(getVersion(db, admin, draftId)).toMatchObject({ status: "draft", description: "Work in progress" });
      expect(loadSheetForTask(db, admin, { taskId, formUrl: URL_OF("task-2"), form: changed(), onEditedDraft: "replace" })).toMatchObject({ kind: "new_version", versionId: draftId });
      expect(getTaskRubricVersionId(db, taskId)).toBe(v1);
      expect(getVersion(db, admin, draftId).status).toBe("draft");
    });

    it("“keep” on a task without a sheet refuses (publish the draft first) and assigns nothing", () => {
      const other = loadSheetForTask(db, admin, { taskId: otherTaskId, formUrl: URL_OF("task-2"), form: loaded() });
      const { versionId: draftId } = editRubric(db, admin, Number(getVersion(db, admin, other.kind === "loaded" ? other.versionId : -1).id));
      const draft = getVersion(db, admin, draftId);
      draft.description = "Half done";
      saveDraft(db, admin, draftId, draft);
      const changed = () => loaded("task-2", (r) => void (firstGrid(r).title = "Renamed"));
      expect(() => loadSheetForTask(db, admin, { taskId, formUrl: URL_OF("task-2"), form: changed(), onEditedDraft: "keep" })).toThrow(/Publish your draft first/);
      expect(getTaskRubricVersionId(db, taskId)).toBeNull();
      expect(getVersion(db, admin, draftId).status).toBe("draft");
    });

    it("refuses non-admins with nothing written", () => {
      const grader: Actor = { id: insertUser(db, "grader").id, role: "grader" };
      expect(() => loadSheetForTask(db, grader, { taskId, formUrl: URL_OF("task-2"), form: loaded() })).toThrow(AccessDeniedError);
      expect(() => putVersionInUse(db, grader, { taskId, versionId: 1 })).toThrow(AccessDeniedError);
      expect(db.select().from(rubricVersions).all()).toEqual([]);
      expect(db.select().from(auditLog).all()).toEqual([]);
      expect(db.select().from(tasks).where(eq(tasks.id, taskId)).get()?.formUrl).toBeNull();
    });

    it("putVersionInUse is atomic: a refused assignment leaves the draft unpublished", () => {
      const first = loadSheetForTask(db, admin, { taskId, formUrl: URL_OF("task-2"), form: loaded() });
      const { versionId: draftId } = editRubric(db, admin, Number(getVersion(db, admin, first.kind === "loaded" ? first.versionId : -1).id));
      db.update(courses).set({ status: "archived" }).where(eq(courses.id, courseId)).run();
      expect(() => putVersionInUse(db, admin, { taskId, versionId: draftId })).toThrow(/archived/);
      expect(getVersion(db, admin, draftId).status).toBe("draft");
    });
  });

  describe("Update from link", () => {
    /** Loaded, then points set in the app (v2, in use). */
    function inUseWithPoints() {
      loadSheetForTask(db, admin, { taskId, formUrl: URL_OF("task-2"), form: loaded() });
      const rubricId = Number(getVersion(db, admin, getTaskRubricVersionId(db, taskId)!).id);
      const { versionId } = editRubric(db, admin, rubricId);
      const draft = getVersion(db, admin, versionId);
      const g = firstGrid(draft);
      g.rows[0].points = { [g.columns[0].id]: 4 };
      saveDraft(db, admin, versionId, draft);
      putVersionInUse(db, admin, { taskId, versionId });
      return versionId;
    }

    it("an unchanged form says nothing changed, even with points set in the app", () => {
      inUseWithPoints();
      expect(updateFromLink(db, admin, { taskId, form: loaded() })).toEqual({ kind: "unchanged" });
      expect(db.select().from(rubricVersions).all()).toHaveLength(2);
    });

    it("a changed form makes a new version (points carried, not yet used) with a diff", () => {
      const inUse = inUseWithPoints();
      const out = updateFromLink(db, admin, {
        taskId,
        form: loaded("task-2", (r) => {
          firstGrid(r).title = "Renamed criterion";
        }),
      });
      expect(out).toMatchObject({ kind: "new_version", version: 3, diff: { renamed: [expect.stringMatching(/→ “Renamed criterion”/)] } });
      expect(getTaskRubricVersionId(db, taskId)).toBe(inUse);
      if (out.kind !== "new_version") throw new Error("expected a new version");
      const g = firstGrid(getVersion(db, admin, out.versionId));
      expect(g.rows[0].points[g.columns[0].id]).toBe(4);

      putVersionInUse(db, admin, { taskId, versionId: out.versionId });
      expect(getTaskRubricVersionId(db, taskId)).toBe(out.versionId);
      expect(getVersion(db, admin, out.versionId).status).toBe("published");
    });

    it("an edited draft asks first, then keeps or replaces", () => {
      inUseWithPoints();
      const rubricId = Number(getVersion(db, admin, getTaskRubricVersionId(db, taskId)!).id);
      const { versionId: draftId } = editRubric(db, admin, rubricId);
      const draft = getVersion(db, admin, draftId);
      draft.description = "Work in progress";
      saveDraft(db, admin, draftId, draft);
      const changed = () => loaded("task-2", (r) => void (firstGrid(r).title = "Renamed again"));

      expect(updateFromLink(db, admin, { taskId, form: changed() })).toMatchObject({ kind: "edited_draft", versionId: draftId });
      expect(updateFromLink(db, admin, { taskId, form: changed(), onEditedDraft: "keep" })).toEqual({ kind: "kept" });
      expect(getVersion(db, admin, draftId).description).toBe("Work in progress");
      expect(updateFromLink(db, admin, { taskId, form: changed(), onEditedDraft: "replace" })).toMatchObject({ kind: "new_version", versionId: draftId });
      expect(firstGrid(getVersion(db, admin, draftId)).title).toBe("Renamed again");
    });

    it("moves only the task the admin acts on, and names the others using the sheet", () => {
      const first = loadSheetForTask(db, admin, { taskId, formUrl: URL_OF("task-2"), form: loaded() });
      loadSheetForTask(db, admin, { taskId: otherTaskId, formUrl: URL_OF("task-2"), form: loaded() });
      const out = updateFromLink(db, admin, { taskId, form: loaded("task-2", (r) => void (firstGrid(r).title = "New")) });
      expect(out).toMatchObject({ kind: "new_version", alsoUsedBy: [{ taskId: otherTaskId, title: "Task 2 (resit)", version: 1 }] });
      if (out.kind !== "new_version") throw new Error("expected a new version");
      putVersionInUse(db, admin, { taskId, versionId: out.versionId });
      expect(getTaskRubricVersionId(db, otherTaskId)).toBe(first.kind === "loaded" ? first.versionId : -1);
    });

    it("a pending new version is offered again instead of “Nothing changed”", () => {
      inUseWithPoints();
      const changed = () => loaded("task-2", (r) => void (firstGrid(r).title = "Renamed criterion"));
      const first = updateFromLink(db, admin, { taskId, form: changed() });
      const again = updateFromLink(db, admin, { taskId, form: changed() });
      expect(again).toMatchObject({ kind: "new_version", versionId: first.kind === "new_version" ? first.versionId : -1, diff: { renamed: [expect.stringMatching(/Renamed criterion/)] } });
    });

    it("a successful read clears “Link broken”, even when nothing changed", () => {
      inUseWithPoints();
      recordLoadFailure(db, admin, taskId, "HTTP 500");
      expect(taskSheetStatuses(db, [taskId]).get(taskId)).toMatchObject({ kind: "link_broken" });
      expect(updateFromLink(db, admin, { taskId, form: loaded() })).toEqual({ kind: "unchanged" });
      expect(taskSheetStatuses(db, [taskId]).get(taskId)).toMatchObject({ kind: "sheet" });
    });

    it("a stored sheet that no longer parses shows as points missing instead of breaking the list", () => {
      loadSheetForTask(db, admin, { taskId, formUrl: URL_OF("task-2"), form: loaded() });
      db.update(rubricVersions).set({ content: { broken: true } as never }).run();
      expect(taskSheetStatuses(db, [taskId]).get(taskId)).toMatchObject({ kind: "points_missing" });
    });

    it("refuses a different form than the sheet in use, and archived courses", () => {
      loadSheetForTask(db, admin, { taskId, formUrl: URL_OF("task-2"), form: loaded() });
      expect(() => updateFromLink(db, admin, { taskId, form: loaded("task-1") })).toThrow(/different form/);
      db.update(courses).set({ status: "archived" }).where(eq(courses.id, courseId)).run();
      expect(() => updateFromLink(db, admin, { taskId, form: loaded() })).toThrow(/archived/);
      expect(db.select().from(rubricVersions).all()).toHaveLength(1);
    });

    it("refuses a task without a link or sheet", () => {
      expect(() => updateFromLink(db, admin, { taskId, form: loaded() })).toThrow(/Load the sheet first/);
    });
  });

  describe("the editor's task", () => {
    it("accepts ?task= only for a task linked to the sheet, else falls back to the sheet's own task", () => {
      const first = loadSheetForTask(db, admin, { taskId, formUrl: URL_OF("task-2"), form: loaded() });
      const rubricId = Number(getVersion(db, admin, first.kind === "loaded" ? first.versionId : -1).id);
      const unrelated = db.insert(tasks).values({ courseId, slug: "task-x", title: "Unrelated", createdAt: new Date() }).returning().get().id;
      expect(editorTaskFor(db, rubricId, String(taskId))).toMatchObject({ id: taskId, title: "Task 2", hasLink: true });
      expect(editorTaskFor(db, rubricId, String(unrelated))).toMatchObject({ id: taskId });
      expect(editorTaskFor(db, rubricId, "abc")).toMatchObject({ id: taskId });
      loadSheetForTask(db, admin, { taskId: otherTaskId, formUrl: URL_OF("task-2"), form: loaded() });
      // the sheet's own task is now the other one (last assigned); the first task is still linked through task_rubric
      expect(editorTaskFor(db, rubricId, String(taskId))).toMatchObject({ id: taskId });
      expect(editorTaskFor(db, rubricId, undefined)).toMatchObject({ id: otherTaskId });
    });
  });

  describe("status per task row", () => {
    it.each([
      [{ hasLink: false, assigned: null, lastAttempt: null }, { kind: "not_loaded" }],
      [{ hasLink: true, assigned: null, lastAttempt: null }, { kind: "not_loaded" }],
      [{ hasLink: true, assigned: null, lastAttempt: { ok: false, reason: "HTTP 404" } }, { kind: "link_broken", reason: "HTTP 404" }],
      [{ hasLink: true, assigned: { version: 2, max: 0 }, lastAttempt: { ok: true } }, { kind: "points_missing", version: 2 }],
      [{ hasLink: true, assigned: { version: 2, max: 10 }, lastAttempt: { ok: true } }, { kind: "sheet", version: 2 }],
      [{ hasLink: true, assigned: { version: 2, max: 10 }, lastAttempt: { ok: false, reason: "closed" } }, { kind: "link_broken", reason: "closed", version: 2 }],
      [{ hasLink: false, assigned: { version: 1, max: 5 }, lastAttempt: { ok: false, reason: "old" } }, { kind: "sheet", version: 1 }],
    ] as const)("%o → %o", (input, expected) => {
      expect(sheetStatusOf(input)).toEqual(expected);
    });

    it("reads each task's latest load attempt from the audit log", () => {
      loadSheetForTask(db, admin, { taskId, formUrl: URL_OF("task-2"), form: loaded() });
      db.update(tasks).set({ formUrl: URL_OF("task-1") }).where(eq(tasks.id, otherTaskId)).run();
      recordLoadFailure(db, admin, otherTaskId, "The form did not return its public structure");
      const statuses = taskSheetStatuses(db, [taskId, otherTaskId]);
      expect(statuses.get(taskId)).toEqual({ kind: "points_missing", version: 1 });
      expect(statuses.get(otherTaskId)).toEqual({ kind: "link_broken", reason: "The form did not return its public structure" });
      // a later success clears it
      loadSheetForTask(db, admin, { taskId: otherTaskId, formUrl: URL_OF("task-1"), form: loaded("task-1") });
      expect(taskSheetStatuses(db, [otherTaskId]).get(otherTaskId)).toMatchObject({ kind: "points_missing" });
    });

    it("recordLoadFailure writes outside any transaction and keeps the reason short", () => {
      recordLoadFailure(db, admin, taskId, "x".repeat(2000));
      const row = db.select().from(auditLog).where(eq(auditLog.action, "rubric.load_failed")).get();
      expect(row?.target).toBe(`task:${taskId}`);
      expect(String(row?.meta?.reason).length).toBeLessThanOrEqual(300);
    });
  });
});

describe("the Link broken query", () => {
  it("is served by the audit_log (target, action) index, not a scan of the log", () => {
    const db = memoryDb();
    const { sql, params } = lastLoadAttemptsQuery(db, ["task:1", "task:2"]).toSQL();
    const plan = db.$client.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[];
    const details = plan.map((p) => p.detail).join("\n");
    expect(details).toMatch(/USING (COVERING )?INDEX audit_log_target_action_idx/);
    expect(details).not.toMatch(/SCAN audit_log(?! USING)/);
  });
});
