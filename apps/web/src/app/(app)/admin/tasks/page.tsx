import { and, eq, inArray } from "drizzle-orm";
import { Archive, ArchiveRestore, Check, ClipboardList, Settings2 } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AddCourseDialog, SyncButton } from "@/components/admin/CourseControls";
import { Table, Td, Th, Tr } from "@/components/data/DataTable";
import { PageHeader } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { Button } from "@/components/ui/button";
import { requireAdmin } from "@/lib/auth/server";
import { checkerClientFromEnv } from "@/lib/checker-client/client";
import { linkSpecsBySlug } from "@/lib/grades/spec-link";
import { getDb } from "@/lib/db/db";
import { submissions, taskSettings, tasks } from "@/lib/db/schema";
import { courseLabel, courseTasks, currentCourse, listCourses } from "../../_lib/context";
import { ownAccess } from "@/lib/moodle/access/connections";
import { MOODLE_CONNECTION_PATH, serviceAccess } from "@/lib/moodle/access/service";
import { shortDateTime } from "../../_lib/view";
import { addCourseAction, listMoodleCoursesAction, setArchivedAction, syncCourseAction } from "./actions";
import { LoadAllButton, LoadSheetButton } from "./SheetLoaders";
import { loadSavedSheetAction } from "./sheet-actions";
import { statusLabel } from "@/lib/rubrics/sheet-status-label";
import { type SheetStatus, taskSheetStatuses } from "@/lib/rubrics/task-sheet";

export const metadata: Metadata = { title: "Tasks & courses" };

function Mapped({ value, label }: { value: string | null; label: string }) {
  return value ? (
    <span className="inline-flex max-w-48 items-center gap-1 truncate text-xs text-pass" title={value}>
      <Check className="size-3.5 shrink-0" aria-label="set" /> <span className="truncate text-ink-2">{label}</span>
    </span>
  ) : (
    <span className="text-xs text-ink-3">not set</span>
  );
}

const CHIP: Record<SheetStatus["kind"], string> = { sheet: "text-pass", points_missing: "text-warn", not_loaded: "text-ink-3", link_broken: "text-danger" };

function SheetChip({ status }: { status: SheetStatus }) {
  const label = statusLabel(status);
  return (
    <span className={`inline-block max-w-56 truncate align-middle text-xs ${CHIP[status.kind]}`} title={label}>
      {label}
    </span>
  );
}

export default async function TasksPage() {
  const admin = await requireAdmin();
  // S18: tasks whose slug names a checker spec get it linked (only empty ids; quiet when the checker is down)
  await linkSpecsBySlug(getDb(), checkerClientFromEnv(), { cacheMs: 60_000 });
  const hasOwnAccess = ownAccess(getDb(), admin.id) !== null;
  const all = listCourses();
  const course = await currentCourse();
  const list = course ? courseTasks(course.id) : [];
  const db = getDb();
  const ids = list.map((t) => t.id);
  const subCounts = new Map<number, number>();
  if (ids.length) {
    for (const s of db
      .select({ taskId: submissions.taskId })
      .from(submissions)
      .where(and(inArray(submissions.taskId, ids), inArray(submissions.status, ["submitted", "reopened"])))
      .all())
      subCounts.set(s.taskId, (subCounts.get(s.taskId) ?? 0) + 1);
  }
  const settings = new Map(ids.length ? db.select().from(taskSettings).where(inArray(taskSettings.taskId, ids)).all().map((s) => [s.taskId, s]) : []);
  const sheets = taskSheetStatuses(db, ids);
  const writable = course?.status === "active";
  const unloaded = list.filter((t) => t.formUrl && sheets.get(t.id)?.kind === "not_loaded");
  const removed = course ? db.select().from(tasks).where(eq(tasks.courseId, course.id)).all().filter((t) => t.removedAt) : [];

  return (
    <>
      <PageHeader
        title="Tasks & courses"
        description="Courses come from Moodle; each task links its Moodle assignment to a grading form, a responses sheet and a check spec."
        actions={<AddCourseDialog listAction={listMoodleCoursesAction} addAction={addCourseAction} />}
      />
      {!hasOwnAccess && (
        <p data-testid="tasks-connect-moodle" className="mx-5 mt-3 rounded-[var(--panel-radius)] border border-warn/40 bg-warn-bg px-3 py-2 text-[0.8125rem] text-warn">
          Adding a course uses your own Moodle access; syncing uses any connected admin&apos;s.{" "}
          <Link href={MOODLE_CONNECTION_PATH} className="font-medium underline">
            Connect Moodle access
          </Link>
        </p>
      )}
      <section aria-labelledby="courses-title" className="px-5 py-4">
        <h2 id="courses-title" className="text-sm font-semibold">
          Courses
        </h2>
        {all.length === 0 ? (
          <p className="mt-1 text-[0.8125rem] text-ink-2">No course yet — add one from Moodle.</p>
        ) : (
          <ul className="mt-2 grid gap-1.5 lg:grid-cols-2">
            {all.map((c) => (
              <li key={c.id} className="flex flex-wrap items-start justify-between gap-2 rounded-[var(--panel-radius)] border border-rule bg-surface px-3 py-2.5">
                <span className="text-[0.8125rem]">
                  <span className="font-medium">{courseLabel(c)}</span>
                  {c.id === course?.id && <span className="ml-1.5 text-xs text-accent">current</span>}
                  <span className="block text-xs text-ink-3">
                    {c.name} · Moodle #{c.moodleCourseId} · {c.status === "archived" ? "archived (read-only)" : `last sync ${shortDateTime(c.lastSyncedAt)}`}
                  </span>
                </span>
                <span className="flex items-start gap-1.5">
                  {c.status === "active" && <SyncButton courseId={c.id} action={syncCourseAction} disabled={!serviceAccess(db, c.id)} />}
                  <form action={setArchivedAction}>
                    <input type="hidden" name="courseId" value={c.id} />
                    <input type="hidden" name="archived" value={c.status === "active" ? "1" : "0"} />
                    <Button type="submit" size="xs" variant="ghost">
                      {c.status === "active" ? (
                        <>
                          <Archive aria-hidden /> Archive
                        </>
                      ) : (
                        <>
                          <ArchiveRestore aria-hidden /> Unarchive
                        </>
                      )}
                    </Button>
                  </form>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      {course && list.length === 0 ? (
        <EmptyState icon={ClipboardList} title="No tasks in this course">
          Tasks are the course&apos;s Moodle assignments; sync the course to import them.
        </EmptyState>
      ) : (
        course && (
          <div className="border-t border-rule bg-surface">
            <Table aria-label={`Tasks of ${courseLabel(course)}`}>
              <thead>
                <tr>
                  <Th>Task</Th>
                  <Th>Moodle</Th>
                  <Th>Due</Th>
                  <Th className="text-right">Submitted</Th>
                  <Th>Grading form</Th>
                  <Th>Sheet</Th>
                  <Th>Responses sheet</Th>
                  <Th>Check spec</Th>
                  <Th>Output</Th>
                  <Th className="w-24">
                    <span className="sr-only">Configure</span>
                  </Th>
                </tr>
              </thead>
              <tbody>
                {list.map((t) => (
                  <Tr key={t.id} data-testid="task-row">
                    <Td className="font-medium">{t.title}</Td>
                    <Td className="font-mono text-xs text-ink-2">{t.moodleCmid ? `cmid ${t.moodleCmid}` : "—"}</Td>
                    <Td className="text-ink-2">{shortDateTime(t.dueAt)}</Td>
                    <Td className="text-right font-mono">{subCounts.get(t.id) ?? 0}</Td>
                    <Td>
                      <Mapped value={t.formUrl} label="Google Form" />
                    </Td>
                    <Td data-testid="task-sheet-status">
                      <SheetChip status={sheets.get(t.id) ?? { kind: "not_loaded" }} />
                      {writable && t.formUrl && sheets.get(t.id)?.kind !== "sheet" && sheets.get(t.id)?.kind !== "points_missing" && (
                        <span className="ml-1.5">
                          <LoadSheetButton taskId={t.id} title={t.title} load={loadSavedSheetAction} />
                        </span>
                      )}
                    </Td>
                    <Td>
                      <Mapped value={t.responsesSheetId} label={t.responsesSheetId ?? ""} />
                    </Td>
                    <Td className="font-mono text-xs">{t.specId ?? <span className="text-ink-3">—</span>}</Td>
                    <Td className="text-xs text-ink-2">{settings.get(t.id)?.appendToSheet ? "DB + sheet" : "DB"}</Td>
                    <Td>
                      <Button asChild size="xs" variant="outline">
                        <Link href={`/admin/tasks/${t.id}/settings`}>
                          <Settings2 aria-hidden /> Configure
                        </Link>
                      </Button>
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
            {writable && <LoadAllButton tasks={unloaded.map((t) => ({ id: t.id, title: t.title }))} load={loadSavedSheetAction} />}
            {removed.length > 0 && (
              <p className="px-5 py-3 text-xs text-ink-3">Removed from Moodle (kept for history): {removed.map((t) => t.title).join(", ")}</p>
            )}
          </div>
        )
      )}
    </>
  );
}
