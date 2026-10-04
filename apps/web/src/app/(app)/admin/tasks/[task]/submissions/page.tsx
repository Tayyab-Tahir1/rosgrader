import { ArrowDown, ArrowUp, Search } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Table, Td, Th, Tr } from "@/components/data/DataTable";
import { PageHeader } from "@/components/shell/AppShell";
import { CopyGroupChip } from "@/components/similarity/CopyChip";
import { type Status, StatusChip } from "@/components/status/StatusChip";
import { Input } from "@/components/ui/input";
import {
  arrangeSubmissions,
  filterCounts,
  loadTaskSubmissions,
  SUBMISSION_FILTERS,
  SUBMISSION_SORTS,
  type SubmissionFilter,
  type SubmissionRow,
  type SubmissionSort,
  type SubmissionState,
} from "@/lib/admin/submissions";
import { loadBoard } from "@/lib/allocation/board";
import { priorGradings } from "@/lib/allocation/rotation";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { cn } from "@/lib/utils";
import { notFoundOn, taskIdParam } from "../../../../_lib/context";
import { shortDate, shortDateTime } from "../../../../_lib/view";
import { graderViews, rotationOf } from "../_lib/board-view";
import { TaskTabs } from "../TaskTabs";
import { assignAction } from "./actions";
import { AssignButton } from "./AssignButton";

export const metadata: Metadata = { title: "Submissions" };

const FILTER_LABEL: Record<SubmissionFilter, string> = {
  all: "All",
  submitted: "Submitted",
  unassigned: "Unassigned",
  "not-graded": "Not graded",
  late: "Late",
};

const STATE_CHIP: Record<SubmissionState, { status: Status; label: string }> = {
  "to-do": { status: "submitted", label: "To do" },
  "in-progress": { status: "in-progress", label: "In progress" },
  "to-review": { status: "needs-human", label: "To review" },
  approved: { status: "graded", label: "Approved" },
  "graded-imported": { status: "graded", label: "Graded (imported)" },
};

const MOODLE_CHIP: Record<SubmissionRow["moodleStatus"], { status: Status; label: string }> = {
  submitted: { status: "submitted", label: "Submitted" },
  draft: { status: "in-progress", label: "Draft" },
  new: { status: "missing", label: "New" },
  reopened: { status: "warn", label: "Reopened" },
};

const SORT_LABEL: Record<SubmissionSort, string> = { name: "Student", submitted: "Submitted", state: "State", grader: "Grader" };

const MAX_QUERY = 100;
const one = <T extends string>(value: string | string[] | undefined, allowed: readonly T[]): T | undefined =>
  allowed.find((a) => a === (Array.isArray(value) ? value[0] : value));

export default async function SubmissionsPage({ params, searchParams }: PageProps<"/admin/tasks/[task]/submissions">) {
  const admin = await requireAdmin();
  const taskId = taskIdParam((await params).task);
  const sp = await searchParams;
  const filter = one(sp.show, SUBMISSION_FILTERS) ?? "all";
  const sort = one(sp.sort, SUBMISSION_SORTS) ?? "name";
  const dir = one(sp.dir, ["asc", "desc"] as const) ?? "asc";
  const q = (Array.isArray(sp.q) ? sp.q[0] : sp.q)?.slice(0, MAX_QUERY) ?? "";
  const db = getDb();
  const actor = actorOf(admin);
  let data;
  let board;
  try {
    data = loadTaskSubmissions(db, actor, taskId);
    board = loadBoard(db, actor, taskId);
  } catch (error) {
    notFoundOn(error);
  }
  const readOnly = data.task.archived || data.task.removed;
  const counts = filterCounts(data.rows);
  const shown = arrangeSubmissions(data.rows, { filter, q, sort, dir });
  const graders = graderViews(board, admin.id);
  const assignable = shown.filter((r) => !readOnly && (r.state === "to-do" || r.state === "in-progress"));
  const assignableIds = new Set(assignable.map((r) => r.studentId));
  const prior = assignable.length ? priorGradings(db, taskId, assignable.map((r) => r.studentId)) : new Map();

  const qs = (next: Record<string, string | undefined>) => {
    const merged = { show: filter === "all" ? undefined : filter, q: q || undefined, sort: sort === "name" ? undefined : sort, dir: dir === "asc" ? undefined : dir, ...next };
    const s = new URLSearchParams(Object.entries(merged).filter((e): e is [string, string] => !!e[1])).toString();
    return `/admin/tasks/${taskId}/submissions${s ? `?${s}` : ""}`;
  };
  const sortHeader = (key: SubmissionSort, className?: string) => {
    const active = sort === key;
    const nextDir = active && dir === "asc" ? "desc" : "asc";
    const Arrow = dir === "asc" ? ArrowUp : ArrowDown;
    return (
      <Th className={className} aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : undefined}>
        <Link href={qs({ sort: key === "name" ? undefined : key, dir: nextDir === "asc" ? undefined : nextDir })} className="inline-flex items-center gap-1 hover:text-ink">
          {SORT_LABEL[key]}
          {active && <Arrow className="size-3" aria-hidden />}
        </Link>
      </Th>
    );
  };

  return (
    <>
      <PageHeader
        title={`Submissions · ${data.task.title}`}
        description={
          <>
            {data.rows.length} with a submission · {counts.unassigned} unassigned · {counts["not-graded"]} not graded · {data.notSubmitted.length} not submitted.
            {readOnly && " Read-only: the course is archived or the assignment was removed from Moodle."}
          </>
        }
      />
      <TaskTabs taskId={taskId} active="submissions" />
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
        <nav aria-label="Filter submissions" className="flex flex-wrap gap-1">
          {SUBMISSION_FILTERS.map((f) => (
            <Link
              key={f}
              href={qs({ show: f === "all" ? undefined : f })}
              aria-current={f === filter ? "true" : undefined}
              className={cn(
                "inline-flex h-7 items-center gap-1.5 rounded-[var(--p-radius-1)] border px-2.5 text-xs font-medium transition-colors",
                f === filter ? "border-ink bg-ink text-bg" : "border-rule-strong text-ink-2 hover:bg-sunken",
              )}
            >
              {FILTER_LABEL[f]}
              <span className="font-mono tabular-nums opacity-70">{counts[f]}</span>
            </Link>
          ))}
        </nav>
        <form role="search" action={`/admin/tasks/${taskId}/submissions`} className="flex w-full max-w-64 items-center gap-1.5">
          {filter !== "all" && <input type="hidden" name="show" value={filter} />}
          {sort !== "name" && <input type="hidden" name="sort" value={sort} />}
          {dir !== "asc" && <input type="hidden" name="dir" value={dir} />}
          <Search className="size-3.5 shrink-0 text-ink-3" aria-hidden />
          <Input name="q" type="search" defaultValue={q} maxLength={MAX_QUERY} placeholder="Name or code" aria-label="Search by name or code" className="h-7 text-xs" />
        </form>
      </div>
      <div className="border-t border-rule bg-surface">
        {shown.length === 0 ? (
          <p className="px-5 py-6 text-[0.8125rem] text-ink-2">{data.rows.length === 0 ? "No submissions yet." : "No students match."}</p>
        ) : (
          <Table aria-label="Submissions">
            <thead>
              <tr>
                {sortHeader("name")}
                <Th>Moodle</Th>
                {sortHeader("submitted")}
                <Th className="text-right">Files</Th>
                {sortHeader("grader")}
                {sortHeader("state")}
                <Th>
                  <span className="sr-only">Actions</span>
                </Th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const state = STATE_CHIP[r.state];
                const moodle = MOODLE_CHIP[r.moodleStatus];
                const canAssign = assignableIds.has(r.studentId);
                return (
                  <Tr key={r.studentId} data-testid="submission-row" data-student={r.name}>
                    <Td>
                      <span className="font-medium">{r.name}</span> <span className="font-mono text-xs text-ink-3">{r.code}</span>
                      {r.copy && (
                        <span className="mt-0.5 block">
                          <CopyGroupChip size={r.copy.size} members={r.copy.members.map((m) => m.name)} strong={r.copy.strong} />
                        </span>
                      )}
                    </Td>
                    <Td>
                      <span className="flex flex-wrap gap-1">
                        <StatusChip status={moodle.status} label={moodle.label} />
                        {r.late && <StatusChip status="late" />}
                        {r.extensionUntil && <StatusChip status="extension" label={`Extension ${shortDate(r.extensionUntil)}`} />}
                      </span>
                    </Td>
                    <Td className="whitespace-nowrap">{r.submittedAt ? shortDateTime(r.submittedAt) : "—"}</Td>
                    <Td className="text-right font-mono">{r.fileCount}</Td>
                    <Td className={cn("whitespace-nowrap", !r.grader && "text-ink-3")}>{r.grader?.name ?? (r.state === "graded-imported" ? "—" : "Unassigned")}</Td>
                    <Td>
                      <StatusChip status={state.status} label={state.label} />
                    </Td>
                    <Td className="whitespace-nowrap text-right">
                      <Link href={`/review/${taskId}/${r.studentId}?view=1`} className="mr-1 text-xs font-medium text-accent hover:underline">
                        Open
                      </Link>
                      {canAssign && (
                        <AssignButton
                          taskId={taskId}
                          graders={graders}
                          action={assignAction}
                          target={{ studentId: r.studentId, name: r.name, currentGraderId: r.grader?.id ?? null, droppedBy: null, rotation: rotationOf(prior.get(r.studentId) ?? [], r.studentId) }}
                        />
                      )}
                    </Td>
                  </Tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </div>
      {data.notSubmitted.length > 0 && (
        <details className="border-t border-rule px-5 py-3" data-testid="not-submitted">
          <summary className="cursor-pointer text-sm font-semibold">Not submitted ({data.notSubmitted.length})</summary>
          <ul className="mt-2 grid gap-1 text-[0.8125rem] sm:grid-cols-2 lg:grid-cols-3">
            {data.notSubmitted.map((s) => (
              <li key={s.studentId}>
                <Link href={`/admin/students/${s.studentId}`} className="hover:underline">
                  {s.name}
                </Link>{" "}
                <span className="font-mono text-xs text-ink-3">{s.code}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
