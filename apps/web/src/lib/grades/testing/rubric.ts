import { readFileSync } from "node:fs";
import path from "node:path";
import type { Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { parseForm } from "@/lib/google/form-parser";
import { weightsFromRows } from "@/lib/google/weights";
import { rubricFromGoogleForm } from "@/lib/rubrics/import-google";
import { assignToTask, publishVersion, saveImportedRubric } from "@/lib/rubrics/repo";

/** Repository root (tests run from apps/web). */
const ROOT = path.resolve(process.cwd(), "../..");

/**
 * Import a SYNTHETIC fixture form (`fixtures/forms/<name>.json`, plus the Numeric weights when a
 * `fixtures/google/<name>-numeric.json` exists), publish it and assign it to the task — the grading sheet the
 * review workspace renders. Returns the assigned version id.
 */
export function assignFixtureRubric(db: Db, admin: Actor, taskId: number, name: "task-1" | "task-2" | "task-3.1" | "task-3.2" = "task-2"): number {
  const fixture = JSON.parse(readFileSync(path.join(ROOT, "fixtures/forms", `${name}.json`), "utf8")) as { fbPublicLoadData: unknown };
  const form = parseForm(fixture.fbPublicLoadData);
  let weights;
  try {
    const numeric = JSON.parse(readFileSync(path.join(ROOT, "fixtures/google", `${name}-numeric.json`), "utf8")) as { values: unknown[][] };
    weights = weightsFromRows(numeric.values);
  } catch {
    weights = undefined;
  }
  const { rubric } = rubricFromGoogleForm(form, { weights });
  // one sheet per task in tests: make the form id unique so re-imports for other tasks don't collide
  const saved = saveImportedRubric(db, admin, rubric, { sourceRef: `${form.formId}#task${taskId}`, taskId });
  publishVersion(db, admin, saved.versionId);
  assignToTask(db, admin, saved.versionId, taskId);
  return saved.versionId;
}
