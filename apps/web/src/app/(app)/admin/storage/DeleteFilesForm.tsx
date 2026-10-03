import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { CourseToReview } from "@/lib/retention/courses";
import { purgeCourseAction } from "./actions";

/** "Delete files" for one course to review: typed-name confirmation, the unpublished warning, disabled with a reason. */
export function DeleteFilesForm({ course: c, deletable }: { course: CourseToReview; deletable: { ok: true } | { ok: false; reason: string } }) {
  return (
    <form action={purgeCourseAction} className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="courseId" value={c.id} />
      <label className="grid gap-1">
        <span className="text-xs text-ink-2">Type the course name to delete all its downloaded files (permanent for an archived course)</span>
        {c.unpublished > 0 && (
          <span className="text-xs text-danger" data-testid="unpublished-warning">
            {c.unpublished} {c.unpublished === 1 ? "submission" : "submissions"} without a published grade will lose {c.unpublished === 1 ? "its" : "their"} files{c.status === "archived" ? " permanently" : " until opened again"}.
          </span>
        )}
        <Input name="confirm" autoComplete="off" className="w-72" aria-label={`Type ${c.name} to confirm`} />
      </label>
      <Button variant="destructive" size="sm" disabled={!deletable.ok}>
        Delete files
      </Button>
      {!deletable.ok && (
        <span className="text-xs text-ink-2" data-testid="delete-disabled-reason">
          {deletable.reason}
        </span>
      )}
    </form>
  );
}
