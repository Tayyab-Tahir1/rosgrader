import { RetrySheetButton } from "@/components/workspace/RetrySheetButton";
import type { Grade } from "@/lib/db/schema";
import { sheetRetryable } from "@/lib/grades/sheet-append";

type Action = () => Promise<{ ok?: boolean; error?: string }>;

/**
 * Where a grade's responses-sheet row stands, for the grader (review page) and admins (grades page):
 * row N · sending… · failed (Retry) · "may already be in the sheet" (Check & reconcile — looks for the row
 * before sending anything). `action` is omitted when the viewer may not act (read-only, someone else's grade).
 */
export function SheetSyncState({
  grade,
  action,
  live = false,
  approved = true,
}: {
  grade: Pick<Grade, "isCurrent" | "isTest" | "sheetStatus" | "sheetRow" | "sheetError" | "updatedAt">;
  action?: Action;
  live?: boolean;
  /** The reviewing admin approved this grade: only then does its row go to the sheet. */
  approved?: boolean;
}) {
  if (grade.sheetStatus === "none") return null;
  if (grade.sheetStatus === "pending" && !approved) {
    return (
      <span data-testid="sheet-after-approval" className="text-ink-3">
        row goes to the sheet after approval
      </span>
    );
  }
  if (grade.sheetStatus === "skipped_safe_mode") {
    // a real grade held back while the app was in safe mode can go out now that it is live
    const retry = sheetRetryable(grade, new Date(), live);
    if (retry && action) {
      return (
        <span className="inline-flex flex-wrap items-center gap-1.5" data-testid="sheet-skipped">
          <span className="text-warn">Held back while safe mode was on</span>
          <RetrySheetButton action={action} label="Send to sheet" />
        </span>
      );
    }
    return (
      <span data-testid="sheet-skipped" className="text-warn" title="Safe mode keeps this grade out of Google Sheets">
        Not sent — {grade.sheetError === "test_grade" ? "test grade" : "safe mode"}
      </span>
    );
  }
  if (grade.sheetStatus === "appended") return <span className="font-mono text-ink-2">sheet row {grade.sheetRow}</span>;
  const next = sheetRetryable(grade);
  const button = action && next && <RetrySheetButton action={action} label={next === "reconcile" ? "Check & reconcile" : "Retry sheet"} />;
  if (next === "reconcile") {
    return (
      <span className="inline-flex flex-wrap items-center gap-1.5" data-testid="sheet-unknown">
        <span className="text-warn" title={grade.sheetError ?? undefined}>
          may already be in the sheet
        </span>
        {button}
      </span>
    );
  }
  if (grade.sheetStatus === "failed") {
    return (
      <span className="inline-flex flex-wrap items-center gap-1.5" data-testid="sheet-failed">
        <span className="max-w-64 truncate text-danger" title={grade.sheetError ?? undefined}>
          not in the responses sheet{grade.sheetError ? ` (${grade.sheetError})` : ""}
        </span>
        {button}
      </span>
    );
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 text-ink-3">
      {next ? "the row did not go out" : "sending to the responses sheet…"}
      {button}
    </span>
  );
}
