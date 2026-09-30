import { hasErrors, lintRubric } from "./lint";
import type { Rubric, RubricStatus } from "./model";

/**
 * Version lifecycle: draft (editable) → published (content frozen, can be assigned to a task and graded
 * with) → frozen (a grade references it: immutable forever, cannot be unassigned-and-deleted). Editing a
 * published or frozen version never changes it — it starts version n+1 as a draft copy of n.
 */
export class RubricLockedError extends Error {
  constructor(
    readonly status: RubricStatus,
    message = `Version is ${status} and cannot change — edit creates a new draft version`,
  ) {
    super(message);
    this.name = "RubricLockedError";
  }
}

export class RubricInvalidError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RubricInvalidError";
  }
}

export function isEditable(status: RubricStatus): boolean {
  return status === "draft";
}

export function assertEditable(status: RubricStatus): void {
  if (!isEditable(status)) throw new RubricLockedError(status);
}

/** A published copy of a draft; refuses drafts with lint errors. */
export function publish(draft: Rubric): Rubric {
  assertEditable(draft.status);
  const issues = lintRubric(draft).filter((i) => i.level === "error");
  if (hasErrors(issues)) throw new RubricInvalidError(`Cannot publish: ${issues.map((i) => i.message).join(" ")}`);
  return { ...draft, status: "published" };
}

/** The status a version takes once a grade references it. Drafts can never be graded with. */
export function statusAfterGrade(status: RubricStatus): RubricStatus {
  if (status === "draft") throw new RubricInvalidError("A draft version cannot be used for grading — publish it first");
  return "frozen";
}

/** "Edit" on a published/frozen version: version n+1 as a draft deep copy of n. */
export function nextDraft(from: Rubric, latestVersion: number = from.version): Rubric {
  const copy = structuredClone(from);
  return { ...copy, version: latestVersion + 1, status: "draft" };
}
