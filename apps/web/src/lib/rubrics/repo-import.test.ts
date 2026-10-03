import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { auditLog, courses, rubricVersions, tasks } from "@/lib/db/schema";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { DEMO_RUBRIC } from "./demo";
import type { ChoiceItem, Rubric } from "./model";
import { editRubric, getVersion, publishVersion, saveDraft, saveImportedRubric } from "./repo";

/** The demo sheet as a fresh form import: no media, every option worth 0 (the public form has no points). */
function fromForm(): Rubric {
  const r = structuredClone(DEMO_RUBRIC);
  r.sections = r.sections.map((s) => ({
    ...s,
    items: s.items
      .filter((i) => i.type !== "media_block")
      .map((i) => {
        if ("options" in i) return { ...i, options: i.options.map((o) => ({ ...o, points: 0 })) };
        if (i.type === "grid") return { ...i, rows: i.rows.map((row) => ({ ...row, points: {} })) };
        return i;
      }),
  }));
  return { ...r, status: "draft", source: "google_form" };
}

const firstChoice = (r: Rubric) => r.sections.flatMap((s) => s.items).find((i): i is ChoiceItem => i.type === "single_choice" && i.options.length > 1)!;

describe("saveImportedRubric — points set in the app survive a reload", () => {
  let db: Db;
  let admin: Actor;
  let taskId: number;

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    admin = { id: insertUser(db, "admin").id, role: "admin" };
    const courseId = db.insert(courses).values({ moodleCourseId: 37892, name: "IAS0220 (synthetic)", createdAt: new Date() }).returning().get().id;
    taskId = db.insert(tasks).values({ courseId, slug: "task-2", title: "Task 2", createdAt: new Date() }).returning().get().id;
  });

  /** Import, publish, then set points in the app (Edit → v2 → publish) like an admin would. */
  function pricedV2() {
    const first = saveImportedRubric(db, admin, fromForm(), { sourceRef: "form-1", taskId });
    publishVersion(db, admin, first.versionId);
    const { versionId } = editRubric(db, admin, Number(getVersion(db, admin, first.versionId).id));
    const draft = getVersion(db, admin, versionId);
    firstChoice(draft).options[0].points = 3;
    saveDraft(db, admin, versionId, draft);
    publishVersion(db, admin, versionId);
    return versionId;
  }

  it("an unchanged form is “unchanged” (no 0-point version) when points are kept", () => {
    const v2 = pricedV2();
    const again = saveImportedRubric(db, admin, fromForm(), { sourceRef: "form-1", keepPoints: true });
    expect(again).toMatchObject({ outcome: "unchanged", versionId: v2 });
    expect(db.select().from(rubricVersions).all()).toHaveLength(2);
  });

  it("a changed form makes a new version that carries the app's points", () => {
    pricedV2();
    const changed = fromForm();
    firstChoice(changed).description = "Clarified in the form";
    const out = saveImportedRubric(db, admin, changed, { sourceRef: "form-1", keepPoints: true });
    expect(out.outcome).toBe("new_version");
    expect(out.diff?.details).toBe(1);
    expect(firstChoice(getVersion(db, admin, out.versionId)).options[0].points).toBe(3);
  });

  it("without keepPoints (Numeric weights applied) the form's points win", () => {
    pricedV2();
    const out = saveImportedRubric(db, admin, fromForm(), { sourceRef: "form-1" });
    expect(out.outcome).toBe("new_version");
    expect(firstChoice(getVersion(db, admin, out.versionId)).options[0].points).toBe(0);
  });

  describe("an edited draft", () => {
    function editedDraft() {
      const first = saveImportedRubric(db, admin, fromForm(), { sourceRef: "form-2" });
      const draft = getVersion(db, admin, first.versionId);
      firstChoice(draft).options[0].points = 5;
      draft.description = "My notes";
      saveDraft(db, admin, first.versionId, draft);
      const changed = fromForm();
      firstChoice(changed).title = "Renamed in the form";
      return { versionId: first.versionId, changed };
    }

    it("“ask” reports it with the diff and writes nothing", () => {
      const { versionId, changed } = editedDraft();
      const out = saveImportedRubric(db, admin, changed, { sourceRef: "form-2", keepPoints: true, onEditedDraft: "ask" });
      expect(out).toMatchObject({ outcome: "edited_draft", versionId });
      expect(out.diff?.renamed).toEqual([expect.stringMatching(/→ “Renamed in the form”/)]);
      expect(getVersion(db, admin, versionId).description).toBe("My notes");
    });

    it("“keep” leaves the draft as it is and is audited", () => {
      const { versionId, changed } = editedDraft();
      expect(saveImportedRubric(db, admin, changed, { sourceRef: "form-2", keepPoints: true, onEditedDraft: "keep" }).outcome).toBe("kept_draft");
      expect(getVersion(db, admin, versionId).description).toBe("My notes");
      expect(db.select().from(auditLog).where(eq(auditLog.action, "rubric.import_kept")).all()).toHaveLength(1);
    });

    it("“replace” takes the form's structure and keeps the draft's points", () => {
      const { versionId, changed } = editedDraft();
      const out = saveImportedRubric(db, admin, changed, { sourceRef: "form-2", keepPoints: true, onEditedDraft: "replace" });
      expect(out).toMatchObject({ outcome: "replaced_draft", versionId });
      const now = getVersion(db, admin, versionId);
      expect(now.description).not.toBe("My notes");
      expect(firstChoice(now)).toMatchObject({ title: "Renamed in the form" });
      expect(firstChoice(now).options[0].points).toBe(5);
    });

    it("the default still refuses (the Import dialog never overwrites silently)", () => {
      const { changed } = editedDraft();
      expect(() => saveImportedRubric(db, admin, changed, { sourceRef: "form-2", keepPoints: true })).toThrow(/edited after it was imported/);
    });
  });
});
