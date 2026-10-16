import { inArray } from "drizzle-orm";
import { Clock, History, LayoutGrid, Search, SlidersHorizontal, UserMinus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Table, Th } from "@/components/data/DataTable";
import { PageHeader } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { type Status, StatusChip } from "@/components/status/StatusChip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { type CellStatus, courseOverview, type MatrixCell } from "@/lib/grades/overview";
import { formatPoints } from "@/lib/grades/score";
import { externalGrades } from "@/lib/db/schema";
import { cn } from "@/lib/utils";
import { courseLabel, currentCourse } from "../../_lib/context";
import { relative, shortDate, shortDateTime } from "../../_lib/view";
import { importedView } from "@/components/status/ImportedChip";
import { MeetingChip } from "@/components/status/MeetingChip";
import { type MeetingMark, meetingMarks, meetingSummary } from "@/lib/meetings/marks";

export const metadata: Metadata = { title: "Overview" };

const STATUS_LABEL: Record<CellStatus, string> = { graded: "Graded", "in-progress": "In progress", submitted: "Submitted", missing: "Missing" };
/** S46: the TA-meeting filter: a student with at least one task in that state. */
const MEETING_LABEL = { attended: "TA met", absent: "TA absent", none: "No TA meeting" } as const;
type MeetingFilter = keyof typeof MEETING_LABEL;

function initials(name: string): string {
  const p = name.split(/\s+/).filter(Boolean);
  return ((p[0]?.[0] ?? "") + (p.length > 1 ? p[p.length - 1][0] : "")).toUpperCase();
}

/** A grade given in Moodle before the app (history only, never published). */
type Imported = { grade: number | null; grader: string | null };

function Cell({ cell, grader, href, imported, meeting }: { cell: MatrixCell; grader: string | null; href: string; imported?: Imported; meeting: MeetingMark | null }) {
  const title = [
    STATUS_LABEL[cell.status],
    cell.detail === "draft" ? "draft in Moodle" : null,
    grader ? `grader ${grader}` : null,
    cell.points !== null ? `${formatPoints(cell.points)} pts${cell.overridden ? ` (override; computed ${formatPoints(cell.computed)})` : ""}` : null,
    cell.adjusted ? "has adjustments" : null,
    cell.late ? "late" : null,
    cell.extensionUntil ? `extension until ${shortDate(cell.extensionUntil)}` : null,
    cell.imported
      ? `${cell.imported.resubmitted ? "Resubmitted after the imported grade — " : ""}${importedView(cell.imported, shortDateTime).title}: ${importedView(cell.imported, shortDateTime).label}`
      : null,
    imported ? `Imported (Moodle): ${imported.grade === null ? "no grade" : formatPoints(imported.grade)}${imported.grader ? ` by ${imported.grader}` : ""}` : null,
    meeting ? meetingSummary(meeting) : null,
    cell.dropped ? `dropped by ${cell.dropped.by} ${relative(cell.dropped.at)}${cell.dropped.reason ? ` · ${cell.dropped.reason}` : ""} — needs reassignment` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <td
      className={cn(
        "h-[var(--row-h-dense)] border-b border-l border-rule px-2",
        cell.status === "missing" && "bg-sunken/50",
        cell.dropped && "bg-warn-bg/60 shadow-[inset_3px_0_0_var(--status-warn)]",
      )}
      title={title}
      data-testid="matrix-cell"
    >
      <Link href={href} className="flex items-center gap-1.5 outline-none focus-visible:underline">
        <StatusChip status={cell.status as Status} iconOnly label={title} />
        {cell.points !== null && (
          <span className={cn("font-mono text-xs tabular-nums", cell.overridden && "underline decoration-dotted")}>
            {formatPoints(cell.points)}
            {cell.adjusted && !cell.overridden && <span className="text-accent">*</span>}
          </span>
        )}
        {cell.points === null && cell.imported && (
          <span
            className={cn(
              "inline-flex items-center gap-0.5 rounded-[var(--chip-radius)] border border-dashed border-rule-strong px-1 font-mono text-xs text-ink-2 tabular-nums",
              cell.imported.resubmitted && "border-warn/50 text-warn line-through decoration-1",
            )}
            data-testid="imported-sheet"
          >
            <History
              className="size-3"
              aria-label={`Imported (${cell.imported.source === "excel" ? "grading workbook, points from Moodle" : "responses sheet"})${cell.imported.resubmitted ? ", resubmitted since" : ""}`}
            />
            {cell.imported.grade === null ? "—" : formatPoints(cell.imported.grade)}
          </span>
        )}
        {cell.points === null && !cell.imported && imported && (
          <span className="inline-flex items-center gap-0.5 font-mono text-xs text-ink-3 tabular-nums" data-testid="imported-moodle">
            <History className="size-3" aria-label="Imported (Moodle)" />
            {imported.grade === null ? "—" : formatPoints(imported.grade)}
          </span>
        )}
        {grader && <span className="font-mono text-[0.6875rem] text-ink-3">{initials(grader)}</span>}
        <span className="ml-auto flex items-center gap-1">
          <MeetingChip mark={meeting} variant="cell" />
          {cell.dropped && <UserMinus className="size-3 text-warn" aria-label="dropped — needs reassignment" />}
          {cell.late && <Clock className="size-3 text-late" aria-label="late" />}
        </span>
      </Link>
    </td>
  );
}

export default async function OverviewPage({ searchParams }: PageProps<"/admin/overview">) {
  const admin = await requireAdmin();
  const course = await currentCourse();
  if (!course) {
    return (
      <>
        <PageHeader title="Course overview" description="Every student against every task: submitted, late, graded, points and grader." />
        <EmptyState
          icon={LayoutGrid}
          title="No course added yet"
          action={
            <Button asChild variant="outline" size="sm">
              <Link href="/admin/tasks">Add a course from Moodle</Link>
            </Button>
          }
        >
          Add the course from Moodle on the Tasks page; the matrix fills in from its assignments and submissions.
        </EmptyState>
      </>
    );
  }
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim().toLowerCase() : "";
  const graderFilter = Number(sp.grader) || null;
  const statusFilter = typeof sp.status === "string" && sp.status in STATUS_LABEL ? (sp.status as CellStatus) : null;
  const lateOnly = sp.late === "1";
  const droppedOnly = sp.dropped === "1";
  const meetingFilter = typeof sp.meeting === "string" && sp.meeting in MEETING_LABEL ? (sp.meeting as MeetingFilter) : null;
  const o = courseOverview(getDb(), actorOf(admin), course.id);
  const graderNames = new Map(o.graders.map((g) => [g.id, g.name]));
  const taskIds = o.tasks.map((t) => t.task.id);
  const imported = new Map(
    (taskIds.length ? getDb().select().from(externalGrades).where(inArray(externalGrades.taskId, taskIds)).all() : [])
      .filter((x) => x.source === "moodle")
      .map((x) => [`${x.taskId}:${x.studentId}`, { grade: x.grade, grader: x.graderLabel }]),
  );
  const meetings = meetingMarks(getDb(), course.id, taskIds);
  const meetingOf = (taskId: number, studentId: number) => meetings.get(`${taskId}:${studentId}`) ?? null;
  const meetingState = (m: MeetingMark | null): MeetingFilter => (m ? (m.attended ? "attended" : "absent") : "none");
  const rows = o.rows.filter(
    (r) =>
      (!q || r.student.name.toLowerCase().includes(q) || (r.student.code ?? "").toLowerCase().includes(q)) &&
      (!graderFilter || r.cells.some((c) => c.graderId === graderFilter)) &&
      (!statusFilter || r.cells.some((c) => c.status === statusFilter)) &&
      (!lateOnly || r.cells.some((c) => c.late)) &&
      (!droppedOnly || r.cells.some((c) => c.dropped)) &&
      (!meetingFilter || o.tasks.some((t) => meetingState(meetingOf(t.task.id, r.student.id)) === meetingFilter)),
  );
  const droppedCount = o.rows.reduce((n, r) => n + r.cells.filter((c) => c.dropped).length, 0);

  return (
    <>
      <PageHeader
        title="Course overview"
        description={`${courseLabel(course)} · ${o.rows.length} students × ${o.tasks.length} tasks. Cells show status, final points and grader; * = adjusted, dotted = override. The magenta calendar is the student's TA meeting for that task.`}
      />
      {o.tasks.length > 0 && (
        <div className="flex flex-wrap border-b border-rule bg-surface" aria-label="Progress per task">
          {o.tasks.map((t) => (
            <Link
              key={t.task.id}
              href={`/admin/tasks/${t.task.id}/submissions`}
              className="max-w-80 min-w-48 flex-1 border-r border-rule px-4 py-3 transition-colors hover:bg-sunken/60"
            >
              <div className="flex items-baseline justify-between">
                <span className="text-[0.8125rem] font-semibold">{t.task.title}</span>
                <span className="text-xs text-ink-3">{t.task.dueAt ? `due ${shortDate(t.task.dueAt)}` : ""}</span>
              </div>
              <div className="mt-2 flex h-1.5 bg-sunken" aria-hidden>
                <span className="bg-graded" style={{ width: `${t.total ? (t.graded / t.total) * 100 : 0}%` }} />
                <span className="bg-submitted/50" style={{ width: `${t.total ? ((t.submitted - t.graded) / t.total) * 100 : 0}%` }} />
              </div>
              <p className="mt-1.5 font-mono text-xs text-ink-2 tabular-nums">
                {t.graded}/{t.submitted} graded · {t.submitted}/{t.total} in{t.late > 0 && <span className="text-late"> · {t.late} late</span>}
              </p>
              <p className="font-mono text-xs text-ink-3 tabular-nums" data-testid="auto-agreement">
                auto agreement {t.autoAgreement === null ? "—" : `${Math.round(t.autoAgreement * 100)}%`}
              </p>
            </Link>
          ))}
        </div>
      )}
      <form className="flex flex-wrap items-center gap-2 px-5 py-3" role="search" aria-label="Filter students">
        <div className="relative w-64">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
          <Input name="q" defaultValue={q} aria-label="Find a student" placeholder="Find student or code" className="h-8 pl-8" />
        </div>
        <NativeSelect name="grader" aria-label="Grader" className="w-44" defaultValue={graderFilter ? String(graderFilter) : ""}>
          <option value="">All graders</option>
          {o.graders.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect name="status" aria-label="Status" className="w-40" defaultValue={statusFilter ?? ""}>
          <option value="">Any status</option>
          {Object.entries(STATUS_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect name="meeting" aria-label="TA meeting" className="w-40" defaultValue={meetingFilter ?? ""}>
          <option value="">Any TA meeting</option>
          {Object.entries(MEETING_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v} (any task)
            </option>
          ))}
        </NativeSelect>
        <label className="ml-1 flex items-center gap-1.5 text-[0.8125rem] text-ink-2">
          <input type="checkbox" name="late" value="1" defaultChecked={lateOnly} className="accent-[var(--accent)]" /> Late only
        </label>
        <label className="ml-1 flex items-center gap-1.5 text-[0.8125rem] text-ink-2">
          <input type="checkbox" name="dropped" value="1" defaultChecked={droppedOnly} className="accent-[var(--accent)]" /> Dropped ({droppedCount})
        </label>
        <Button type="submit" variant="outline" size="sm">
          <SlidersHorizontal aria-hidden /> Apply
        </Button>
        <div className="ml-auto flex flex-wrap items-center gap-1.5" aria-label="Legend">
          {(["graded", "in-progress", "submitted", "missing"] as const).map((s) => (
            <StatusChip key={s} status={s} />
          ))}
          <MeetingChip mark={{ attended: true, score: 8, taName: "", date: "", count: 1 }} legend="TA met · rating" />
          <MeetingChip mark={{ attended: false, score: null, taName: "", date: "", count: 1 }} legend="TA absent" />
        </div>
      </form>
      <div className="border-t border-rule bg-surface">
        <Table aria-label="Students by task" className="text-xs">
          <thead>
            <tr>
              <Th className="sticky left-0 z-10 min-w-44">Student</Th>
              <Th>Code</Th>
              {o.tasks.map((t) => (
                <Th key={t.task.id} className="min-w-28 border-l border-rule">
                  {t.task.title}
                </Th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.student.id} className="hover:bg-sunken/60" data-testid="matrix-row">
                <td className="sticky left-0 z-10 h-[var(--row-h-dense)] border-b border-rule bg-surface pr-3 pl-5 text-[0.8125rem] font-medium whitespace-nowrap">
                  <Link href={`/admin/students/${r.student.id}`} className="hover:underline">
                    {r.student.name}
                  </Link>
                </td>
                <td className="border-b border-rule px-3 font-mono text-ink-2">{r.student.code}</td>
                {r.cells.map((cell, i) => (
                  <Cell
                    key={o.tasks[i].task.id}
                    cell={cell}
                    grader={cell.graderId ? (graderNames.get(cell.graderId) ?? null) : null}
                    href={cell.status === "missing" ? `/admin/students/${r.student.id}` : `/review/${o.tasks[i].task.id}/${r.student.id}?view=1`}
                    imported={imported.get(`${o.tasks[i].task.id}:${r.student.id}`)}
                    meeting={meetingOf(o.tasks[i].task.id, r.student.id)}
                  />
                ))}
              </tr>
            ))}
          </tbody>
        </Table>
        {rows.length === 0 && <p className="px-5 py-6 text-[0.8125rem] text-ink-2">No students match these filters.</p>}
      </div>
    </>
  );
}
