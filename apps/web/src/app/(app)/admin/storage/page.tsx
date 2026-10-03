import type { Metadata } from "next";
import { Section } from "@/components/admin/UserTables";
import { PageHeader } from "@/components/shell/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { requireAdmin } from "@/lib/auth/server";
import { dataDir, getDb } from "@/lib/db/db";
import { formatDateTime } from "@/lib/format";
import { courseDeletable, coursesToReview } from "@/lib/retention/courses";
import { lastRuns } from "@/lib/retention/run";
import { getRetentionSettings } from "@/lib/retention/settings";
import { DISK_WARN_PERCENT, formatBytes, storageUsage } from "@/lib/retention/usage";
import { keepCourseAction, purgeCourseAction, runCleanupAction, saveRetentionAction } from "./actions";

export const metadata: Metadata = { title: "Storage" };

const ERRORS: Record<string, string> = {
  invalid_retention_settings: "Each period must be a whole number of days between 1 and 3650.",
  confirmation_mismatch: "Type the course name exactly to confirm. Nothing was deleted.",
  course_not_found: "That course no longer exists.",
  safe_mode: "Safe mode is on: only an allowlisted sandbox course's files can be deleted. Nothing was deleted.",
  cleanup_busy: "A cleanup or a server update is running. Try again in a minute; nothing was deleted.",
};

function DaysField({ name, label, value, help }: { name: string; label: string; value: number; help: string }) {
  return (
    <label className="grid max-w-[60ch] gap-1">
      <span className="font-medium">{label}</span>
      <span className="flex items-center gap-2">
        <Input name={name} type="number" min={1} max={3650} step={1} required defaultValue={value} className="w-24" />
        <span className="text-ink-2">days</span>
      </span>
      <span className="text-xs text-ink-2">{help}</span>
    </label>
  );
}

export default async function StoragePage({ searchParams }: PageProps<"/admin/storage">) {
  await requireAdmin();
  const { ran, saved, kept, purged, error } = await searchParams;
  const db = getDb();
  const usage = await storageUsage(db, dataDir());
  const settings = getRetentionSettings(db);
  const runs = lastRuns(db);
  const review = coursesToReview(db, settings, new Date());
  const total = usage.categories.reduce((n, c) => n + c.bytes, 0);
  const full = usage.disk !== null && usage.disk.usedPercent >= DISK_WARN_PERCENT;
  return (
    <>
      <PageHeader title="Storage" description="What ROSGrader keeps on the server, and the daily cleanup (04:00) that removes local copies it no longer needs." />
      {full && (
        <p role="alert" data-testid="disk-warning" className="mx-5 mt-4 rounded-[var(--panel-radius)] border border-fail/40 bg-fail-bg px-3 py-2 text-[0.8125rem] text-fail">
          The disk is {usage.disk!.usedPercent}% full ({formatBytes(usage.disk!.freeBytes)} free). Run the cleanup, shorten the periods below or free space on the server.
        </p>
      )}
      {typeof error === "string" && (
        <p role="alert" data-testid="storage-error" className="mx-5 mt-4 text-[0.8125rem] text-danger">
          {ERRORS[error] ?? "That did not work. Try again."}
        </p>
      )}
      <Section title="Disk use" description={usage.disk ? `${usage.disk.usedPercent}% of the disk is used · ${formatBytes(usage.disk.freeBytes)} free` : "Free space could not be read."}>
        <table className="mx-5 mb-5 w-[calc(100%-2.5rem)] max-w-2xl text-[0.8125rem]" data-testid="storage-usage">
          <tbody>
            {usage.categories.map((c) => (
              <tr key={c.key} className="border-b border-rule last:border-0" data-testid={`usage-${c.key}`}>
                <th scope="row" className="py-1.5 pr-3 text-left font-normal">
                  {c.label}
                </th>
                <td className="w-1/3 py-1.5 pr-3" aria-hidden>
                  <span className="block h-1.5 rounded-full bg-accent" style={{ width: `${total > 0 ? Math.max(1, (c.bytes / total) * 100) : 0}%` }} />
                </td>
                <td className="py-1.5 text-right tabular-nums">{formatBytes(c.bytes)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
      <section id="cleanup">
        <Section
          title="Cleanup"
          description="Removes downloaded files of students whose grade was published (opening the student downloads them again), stale temporary folders, superseded analysis reports and old sent mail. Grades, grading sheets and the audit log are never touched."
          actions={
            <form action={runCleanupAction}>
              <Button variant="outline" size="sm" data-testid="run-cleanup">
                Run cleanup now
              </Button>
            </form>
          }
        >
          <div className="grid gap-2 px-5 pb-5 text-[0.8125rem]" data-testid="cleanup-runs">
            {typeof ran === "string" && <p role="status" className="text-pass">Cleanup finished.</p>}
            {runs.length === 0 && <p className="text-ink-2">No cleanup has run yet. The first runs tonight at 04:00.</p>}
            {runs.map((r) => (
              <p key={r.id} data-testid="cleanup-run" className="flex flex-wrap gap-x-2">
                <strong className="font-medium">{formatDateTime(r.startedAt)}</strong>
                <span className="text-ink-2">{r.trigger === "manual" ? "manual" : "daily"}</span>
                {r.skipped ? (
                  <span className="text-ink-2">skipped: {r.skipped}</span>
                ) : (
                  <span>
                    freed <strong data-testid="cleanup-freed">{formatBytes(r.bytesFreed)}</strong> · {r.counts?.submissions ?? 0} students&apos; files · {r.counts?.reports ?? 0} reports · {r.counts?.outbox ?? 0} mails · {r.counts?.tmp ?? 0} temp folders
                  </span>
                )}
                {r.error && <span className="text-danger">({r.error})</span>}
              </p>
            ))}
          </div>
        </Section>
      </section>
      <section id="settings">
        <Section title="Cleanup periods" description="Only a grade really published to Moodle counts, never a dry run or a test grade. While safe mode is on, only the allowlisted sandbox Moodle courses can lose files at all.">
          <form action={saveRetentionAction} className="grid gap-4 px-5 pb-5 text-[0.8125rem]" data-testid="retention-settings">
            {saved === "1" && <p role="status" className="text-pass">Saved.</p>}
            <label className="flex items-center gap-2">
              <input type="checkbox" name="enabled" defaultChecked={settings.enabled} className="size-4 accent-[var(--color-accent)]" />
              Run the cleanup every day at 04:00
            </label>
            <DaysField name="purgeAfterPublishDays" label="Downloaded files after publishing" value={settings.purgeAfterPublishDays} help="A student's files for a task go this long after their grade was published. They are downloaded from Moodle again when someone opens the student." />
            <DaysField
              name="archivedCourseDays"
              label="Archived courses"
              value={settings.archivedCourseDays}
              help="Published students' files in an archived course go this long after archiving (the archive date decides, however long ago the grade was published). This is permanent: an archived course cannot download files from Moodle again. Unpublished students' files stay until you delete the course's files below."
            />
            <DaysField name="outboxDays" label="Sent mail" value={settings.outboxDays} help="Sent, suppressed and failed outbox rows." />
            <DaysField name="reminderAfterEndDays" label="Course reminder" value={settings.reminderAfterEndDays} help="Courses are listed under “Courses to review” this long after they ended." />
            <div>
              <Button variant="outline">Save periods</Button>
            </div>
          </form>
        </Section>
      </section>
      <section id="review" data-testid="courses-to-review">
        <Section title={`Courses to review (${review.length})`} description="Courses that ended a while ago. Keep their data for another period, or delete their downloaded files. Grades stay either way.">
          <div className="grid gap-4 px-5 pb-5 text-[0.8125rem]">
            {typeof kept === "string" && <p role="status" className="text-pass">Kept.</p>}
            {typeof purged === "string" && <p role="status" className="text-pass">Deleted {formatBytes(Number(purged) || 0)} of files.</p>}
            {review.length === 0 && <p className="text-ink-2">Nothing to review.</p>}
            {review.map((c) => (
              <div key={c.id} className="grid gap-2 border-b border-rule pb-3" data-testid="review-course">
                <p>
                  <strong className="font-medium">{c.name}</strong>
                  {c.status === "archived" && " (archived)"} <span className="text-ink-2">ended {formatDateTime(c.endedAt)}{c.endSource === "deadline" ? " (last deadline)" : ""}</span>
                </p>
                <div className="flex flex-wrap items-end gap-3">
                  <form action={keepCourseAction}>
                    <input type="hidden" name="courseId" value={c.id} />
                    <Button variant="outline" size="sm">
                      Keep for another period
                    </Button>
                  </form>
{(() => {
                    const deletable = courseDeletable(db, c.id);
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
                  })()}
                </div>
              </div>
            ))}
          </div>
        </Section>
      </section>
    </>
  );
}
