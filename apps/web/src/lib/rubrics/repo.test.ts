import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError, type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { auditLog, courses, grades, rubricVersions, students, taskRubric, tasks } from "@/lib/db/schema";
import { saveMedia } from "@/lib/media/store";
import { png } from "@/lib/media/test-files";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { DEMO_RUBRIC } from "./demo";
import { type Rubric, unitsOf } from "./model";
import {
  assignToTask,
  attachMediaIds,
  createRubric,
  deleteDraft,
  duplicateRubric,
  editRubric,
  getRubricDetail,
  getTaskRubricVersionId,
  getVersion,
  getVersionForGrading,
  listPublishedVersions,
  listRubrics,
  listTaskBriefs,
  markVersionGraded,
  publishVersion,
  saveDraft,
  saveImportedRubric,
} from "./repo";
import { RubricInvalidError, RubricLockedError } from "./versioning";

/** The demo rubric without media (media must exist in storage to be referenced). */
function content(): Rubric {
  const r = structuredClone(DEMO_RUBRIC);
  r.sections = r.sections.map((s) => ({ ...s, items: s.items.filter((i) => i.type !== "media_block") }));
  return { ...r, status: "draft" };
}

describe("rubric repository", () => {
  let db: Db;
  let admin: Actor;
  let grader: Actor;
  let taskId: number;

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    admin = { id: insertUser(db, "admin").id, role: "admin" };
    grader = { id: insertUser(db, "grader").id, role: "grader" };
    const courseId = db.insert(courses).values({ moodleCourseId: 37892, name: "IAS0220 (synthetic)", createdAt: new Date() }).returning().get().id;
    taskId = db.insert(tasks).values({ courseId, slug: "task-3-1", title: "Task 3.1", createdAt: new Date() }).returning().get().id;
  });

  const gradeWith = (versionId: number) => {
    const student = db.insert(students).values({ fullName: "Synthetic Student", createdAt: new Date() }).returning().get();
    db.insert(grades)
      .values({ taskId, studentId: student.id, graderId: grader.id, answers: {}, rubricVersionId: versionId, createdAt: new Date(), updatedAt: new Date() })
      .run();
    markVersionGraded(db, versionId);
  };

  it("creates a rubric with a v1 draft and audits it", () => {
    const { rubricId, versionId } = createRubric(db, admin, { title: "Task 3.1 sheet", taskId, content: content() });
    const v = getVersion(db, admin, versionId);
    expect(v).toMatchObject({ id: String(rubricId), version: 1, status: "draft", title: "Task 3.1 sheet", taskId });
    expect(unitsOf(v)).toHaveLength(unitsOf(content()).length);
    expect(db.select().from(auditLog).all().map((a) => a.action)).toContain("rubric.create");
  });

  it("is admin-only for every mutation and listing", () => {
    const { versionId, rubricId } = createRubric(db, admin, { title: "S", content: content() });
    expect(() => createRubric(db, grader, { title: "x" })).toThrow(AccessDeniedError);
    expect(() => saveDraft(db, grader, versionId, content())).toThrow(AccessDeniedError);
    expect(() => publishVersion(db, grader, versionId)).toThrow(AccessDeniedError);
    expect(() => editRubric(db, grader, rubricId)).toThrow(AccessDeniedError);
    expect(() => listRubrics(db, grader)).toThrow(AccessDeniedError);
    expect(() => getVersion(db, grader, versionId)).toThrow(AccessDeniedError);
    expect(() => getVersionForGrading(db, grader, versionId)).toThrow(AccessDeniedError);
  });

  it("saves drafts with derived keys, and publishing freezes content", () => {
    const { versionId } = createRubric(db, admin, { title: "S", content: content() });
    const edited = content();
    edited.sections[1].items[0].title = "Criterion 1.  Structure";
    const saved = saveDraft(db, admin, versionId, edited);
    expect(unitsOf(saved.content)[2].key).toBe("Criterion 1.  Structure [The package folder is named ias0220_xxxxxx]");
    expect(unitsOf(saved.content)[2].keyNorm).toBe("Criterion 1. Structure [The package folder is named ias0220_xxxxxx]");
    publishVersion(db, admin, versionId);
    expect(() => saveDraft(db, admin, versionId, content())).toThrow(RubricLockedError);
    expect(getVersionForGrading(db, grader, versionId).status).toBe("published");
  });

  it("refuses to publish an invalid sheet", () => {
    const { versionId } = createRubric(db, admin, { title: "Empty" });
    expect(() => publishVersion(db, admin, versionId)).toThrow(RubricInvalidError);
  });

  it("refuses references to media that was never stored", () => {
    const { versionId } = createRubric(db, admin, { title: "S", content: content() });
    const r = content();
    r.sections[0].media = [{ id: "m", kind: "image", mediaId: "f".repeat(64), alt: "x" }];
    expect(() => saveDraft(db, admin, versionId, r)).toThrow(DomainError);
  });

  it("accepts references to stored media", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "rg-media-"));
    try {
      const { row } = saveMedia(db, admin, { bytes: png(), originalName: "p.png" }, { dir });
      const { versionId } = createRubric(db, admin, { title: "S", content: content() });
      const r = content();
      r.sections[0].media = [{ id: "m", kind: "image", mediaId: row.id, alt: "diagram" }];
      expect(saveDraft(db, admin, versionId, r).content.sections[0].media?.[0].mediaId).toBe(row.id);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a graded version is immutable; edit creates n+1 as a draft copy", () => {
    const { rubricId, versionId } = createRubric(db, admin, { title: "S", content: content() });
    publishVersion(db, admin, versionId);
    gradeWith(versionId);
    expect(getVersion(db, admin, versionId).status).toBe("frozen");
    expect(() => saveDraft(db, admin, versionId, content())).toThrow(RubricLockedError);
    expect(() => deleteDraft(db, admin, versionId)).toThrow(RubricLockedError);

    const next = editRubric(db, admin, rubricId);
    expect(next.created).toBe(true);
    const v2 = getVersion(db, admin, next.versionId);
    expect(v2).toMatchObject({ version: 2, status: "draft" });
    expect(editRubric(db, admin, rubricId)).toEqual({ versionId: next.versionId, created: false });
    const changed = { ...v2, title: "Changed in v2" };
    saveDraft(db, admin, next.versionId, changed);
    expect(getVersion(db, admin, versionId).title).toBe("S");
    expect(getRubricDetail(db, admin, rubricId).versions.map((v) => [v.version, v.status])).toEqual([
      [2, "draft"],
      [1, "frozen"],
    ]);
  });

  it("drafts can never be graded with", () => {
    const { versionId } = createRubric(db, admin, { title: "S", content: content() });
    expect(() => markVersionGraded(db, versionId)).toThrow(RubricInvalidError);
  });

  it("assigns only published versions to a task", () => {
    const { versionId } = createRubric(db, admin, { title: "S", content: content() });
    expect(() => assignToTask(db, admin, versionId, taskId)).toThrow(/Publish/);
    publishVersion(db, admin, versionId);
    assignToTask(db, admin, versionId, taskId);
    expect(getTaskRubricVersionId(db, taskId)).toBe(versionId);
    const list = listRubrics(db, admin);
    expect(list[0]).toMatchObject({ taskTitle: "Task 3.1", courseName: "IAS0220 (synthetic)", assignedTo: [{ taskId, version: 1 }], published: { id: versionId } });
  });

  it("duplicates a published version into a new native rubric", () => {
    const { versionId } = createRubric(db, admin, { title: "Original", content: content() });
    publishVersion(db, admin, versionId);
    expect(listPublishedVersions(db, admin)).toHaveLength(1);
    const copy = duplicateRubric(db, admin, versionId, { title: "Copy for 2027" });
    const v = getVersion(db, admin, copy.versionId);
    expect(v).toMatchObject({ title: "Copy for 2027", version: 1, status: "draft", source: "native" });
    expect(unitsOf(v)).toEqual(unitsOf(getVersion(db, admin, versionId)));
  });

  it("deletes a lone draft together with its rubric", () => {
    const { versionId } = createRubric(db, admin, { title: "Scratch" });
    expect(deleteDraft(db, admin, versionId)).toEqual({ rubricDeleted: true });
    expect(listRubrics(db, admin)).toEqual([]);
  });

  it("coalesces autosave audit entries", () => {
    const { versionId } = createRubric(db, admin, { title: "S", content: content() });
    const t0 = new Date("2026-10-01T10:00:00Z");
    saveDraft(db, admin, versionId, content(), t0);
    saveDraft(db, admin, versionId, content(), new Date(t0.getTime() + 5_000));
    saveDraft(db, admin, versionId, content(), new Date(t0.getTime() + 11 * 60_000));
    expect(db.select().from(auditLog).where(eq(auditLog.action, "rubric.draft_saved")).all()).toHaveLength(2);
  });

  describe("re-import", () => {
    const imported = () => ({ ...content(), source: "google_form" as const });

    it("is idempotent and never mutates a published or frozen version", () => {
      const first = saveImportedRubric(db, admin, imported(), { sourceRef: "form-1", taskId });
      expect(first.outcome).toBe("created");
      expect(saveImportedRubric(db, admin, imported(), { sourceRef: "form-1" }).outcome).toBe("unchanged");

      const changed = imported();
      changed.sections[1].items[0].title = "Criterion 1. Renamed";
      expect(saveImportedRubric(db, admin, changed, { sourceRef: "form-1" })).toMatchObject({ outcome: "updated_draft", versionId: first.versionId });

      publishVersion(db, admin, first.versionId);
      gradeWith(first.versionId);
      const again = imported();
      again.title = "Re-imported";
      const third = saveImportedRubric(db, admin, again, { sourceRef: "form-1" });
      expect(third.outcome).toBe("new_version");
      expect(getVersion(db, admin, first.versionId).sections[1].items[0].title).toBe("Criterion 1. Renamed");
      expect(getVersion(db, admin, third.versionId)).toMatchObject({ version: 2, status: "draft", title: "Re-imported" });
      expect(db.select().from(rubricVersions).all()).toHaveLength(2);
    });
  });

  describe("review fixes", () => {
    const withMissingImage = (): Rubric => {
      const r = { ...content(), source: "google_form" as const };
      r.sections[0].media = [{ id: "m-1-0", kind: "image", mediaId: null, alt: "drawing", sourceRef: "1:0:s-blob-v1-IMAGE-x" }];
      return r;
    };

    it("refuses to overwrite a re-imported draft that an admin edited", () => {
      const first = saveImportedRubric(db, admin, withMissingImage(), { sourceRef: "form-2" });
      const edited = getVersion(db, admin, first.versionId);
      edited.title = "Hand-tuned points";
      saveDraft(db, admin, first.versionId, edited);
      const changed = withMissingImage();
      changed.sections[1].items[0].title = "Criterion 1. From Google again";
      expect(() => saveImportedRubric(db, admin, changed, { sourceRef: "form-2" })).toThrow(/edited after it was imported/);
      expect(getVersion(db, admin, first.versionId).title).toBe("Hand-tuned points");
    });

    it("merges retried pictures into the current draft and keeps them on a later import without images", () => {
      const dir = mkdtempSync(path.join(tmpdir(), "rg-media-"));
      try {
        const { row } = saveMedia(db, admin, { bytes: png(), originalName: "p.png" }, { dir });
        const first = saveImportedRubric(db, admin, withMissingImage(), { sourceRef: "form-3" });
        // Meanwhile the admin edits the draft; the retry must not undo that.
        const edited = getVersion(db, admin, first.versionId);
        edited.description = "Edited during the download";
        saveDraft(db, admin, first.versionId, edited);
        expect(attachMediaIds(db, admin, first.versionId, { "m-1-0": { mediaId: row.id } })).toEqual({ attached: 1 });
        const now = getVersion(db, admin, first.versionId);
        expect(now.description).toBe("Edited during the download");
        expect(now.sections[0].media?.[0].mediaId).toBe(row.id);
        // Re-importing without Forms API access carries the stored picture over instead of dropping it.
        const again = saveImportedRubric(db, admin, { ...withMissingImage(), description: "Edited during the download" }, { sourceRef: "form-3" });
        expect(again.outcome).toBe("unchanged");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("never attaches pictures to a published version", () => {
      const { versionId } = createRubric(db, admin, { title: "S", content: content() });
      publishVersion(db, admin, versionId);
      expect(() => attachMediaIds(db, admin, versionId, {})).toThrow(RubricLockedError);
    });
  });

  describe("fix 2 — archived courses and removed tasks", () => {
    const archivedTask = () => {
      const c = db.insert(courses).values({ moodleCourseId: 11111, name: "IAS0220 2025 (archived)", status: "archived", createdAt: new Date() }).returning().get();
      return db.insert(tasks).values({ courseId: c.id, slug: "task-old", title: "Old task", createdAt: new Date() }).returning().get().id;
    };
    const removedTask = () => {
      const c = db.select().from(courses).get()!;
      return db.insert(tasks).values({ courseId: c.id, slug: "task-gone", title: "Removed task", removedAt: new Date(), createdAt: new Date() }).returning().get().id;
    };
    const published = () => {
      const { versionId } = createRubric(db, admin, { title: "S", content: content() });
      publishVersion(db, admin, versionId);
      return versionId;
    };

    it("refuses to assign a sheet to a task of an archived course or a removed task", () => {
      const v = published();
      expect(() => assignToTask(db, admin, v, archivedTask())).toThrow(/archived/);
      expect(() => assignToTask(db, admin, v, removedTask())).toThrow(/removed/);
      expect(db.select().from(taskRubric).all()).toEqual([]);
    });

    it("refuses to link a new, duplicated or imported sheet to such tasks", () => {
      const v = published();
      const archived = archivedTask();
      const removed = removedTask();
      expect(() => createRubric(db, admin, { title: "x", taskId: archived })).toThrow(/archived/);
      expect(() => createRubric(db, admin, { title: "x", taskId: removed })).toThrow(/removed/);
      expect(() => duplicateRubric(db, admin, v, { taskId: archived })).toThrow(/archived/);
      expect(() => saveImportedRubric(db, admin, { ...content(), source: "google_form" }, { sourceRef: "form-x", taskId: removed })).toThrow(/removed/);
      expect(listRubrics(db, admin).map((r) => r.title)).toEqual(["S"]);
    });

    it("the task picker lists only writable, current tasks", () => {
      archivedTask();
      removedTask();
      expect(listTaskBriefs(db, admin).map((t) => t.title)).toEqual(["Task 3.1"]);
    });
  });
});
