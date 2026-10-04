import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Search, SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import { Table, Td, Th, Tr } from "@/components/data/DataTable";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import type { PastGradingRow, PastSort } from "@/lib/history/responses/past-summary";
import { fmtGrade } from "./HistorySummary";
import { type HistoryParams, HISTORY_PATH, historyHref, sortHref } from "./params";

/** /queue/history (S27b): every past grading the viewer may see, dense, sortable, filtered and paged by the URL. */

const SOURCE: Record<PastGradingRow["source"], string> = { upload: "Imported file", sheet: "Google Sheet" };

interface Props {
  items: PastGradingRow[];
  total: number;
  page: number;
  pageSize: number;
  params: HistoryParams;
  isAdmin: boolean;
  /** Tasks for the filter: the ones with past grading in this scope. */
  tasks: { taskId: number; taskTitle: string }[];
  /** Formats a date in the app's time zone (the page passes its helper). */
  when: (d: Date) => string;
}

function SortTh({ params, sort, children, className }: { params: HistoryParams; sort: PastSort; children: string; className?: string }) {
  const active = params.sort === sort;
  const Icon = params.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <Th aria-sort={active ? (params.dir === "asc" ? "ascending" : "descending") : undefined} className={className}>
      <Link href={sortHref(params, sort)} className="inline-flex items-center gap-1 hover:text-ink">
        {children}
        {active && <Icon className="size-3" aria-hidden />}
      </Link>
    </Th>
  );
}

const ORDERS: [string, string][] = [
  ["date:desc", "Newest first"],
  ["date:asc", "Oldest first"],
  ["grade:desc", "Highest grade"],
  ["grade:asc", "Lowest grade"],
  ["student:asc", "Student A–Z"],
  ["task:asc", "Task"],
];

/** The Sort by choices; a header-chosen order that is not among them (e.g. Student Z–A) is kept as an extra choice. */
function orders(p: HistoryParams): [string, string][] {
  const current = `${p.sort}:${p.dir}`;
  return ORDERS.some(([v]) => v === current) ? ORDERS : [...ORDERS, [current, `${p.sort[0].toUpperCase()}${p.sort.slice(1)}, ${p.dir === "asc" ? "ascending" : "descending"}`]];
}

function Filters({ params, isAdmin, tasks }: Pick<Props, "params" | "isAdmin" | "tasks">) {
  return (
    <form action={HISTORY_PATH} className="flex flex-wrap items-center gap-2 px-5 py-3" role="search" aria-label="Filter past grading">
      {isAdmin && (
        <NativeSelect name="scope" aria-label="Whose grading" className="w-40" defaultValue={params.scope}>
          <option value="mine">My grading</option>
          <option value="all">All graders</option>
        </NativeSelect>
      )}
      <NativeSelect name="task" aria-label="Task" className="w-36" defaultValue={params.taskId ? String(params.taskId) : ""}>
        <option value="">All tasks</option>
        {tasks.map((t) => (
          <option key={t.taskId} value={t.taskId}>
            {t.taskTitle}
          </option>
        ))}
      </NativeSelect>
      <div className="relative w-full min-w-0 sm:w-60">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
        <Input type="search" name="q" defaultValue={params.search} aria-label="Find a student" placeholder="Student name or code" className="h-8 pl-8" />
      </div>
      <NativeSelect name="order" aria-label="Sort by" className="w-40" defaultValue={`${params.sort}:${params.dir}`}>
        {orders(params).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </NativeSelect>
      <Button type="submit" variant="outline" size="sm">
        <SlidersHorizontal aria-hidden /> Apply
      </Button>
    </form>
  );
}

function Pager({ params, total, page, pageSize }: Pick<Props, "params" | "total" | "page" | "pageSize">) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  return (
    <nav aria-label="Pages" className="flex items-center justify-between gap-3 px-5 py-3 text-[0.8125rem] text-ink-2">
      <span className="font-mono text-xs tabular-nums">
        {from}–{Math.min(total, page * pageSize)} of {total}
      </span>
      <span className="flex items-center gap-1">
        {page > 1 && (
          <Button asChild variant="outline" size="sm">
            <Link href={historyHref(params, { page: page - 1 })} aria-label="Previous page">
              <ChevronLeft aria-hidden /> Previous
            </Link>
          </Button>
        )}
        {page < pages && (
          <Button asChild variant="outline" size="sm">
            <Link href={historyHref(params, { page: page + 1 })} aria-label="Next page">
              Next <ChevronRight aria-hidden />
            </Link>
          </Button>
        )}
      </span>
    </nav>
  );
}

export function HistoryTable({ items, total, page, pageSize, params, isAdmin, tasks, when }: Props) {
  const all = params.scope === "all";
  return (
    <div className="bg-surface" data-testid="history-table">
      <Filters params={params} isAdmin={isAdmin} tasks={tasks} />
      <Table aria-label="Past grading">
        <thead>
          <tr>
            <SortTh params={params} sort="student">
              Student
            </SortTh>
            <SortTh params={params} sort="task" className="hidden sm:table-cell">
              Task
            </SortTh>
            <SortTh params={params} sort="grade" className="text-right">
              Grade
            </SortTh>
            <SortTh params={params} sort="date" className="hidden sm:table-cell">
              Date
            </SortTh>
            {all && <Th className="hidden md:table-cell">Grader</Th>}
            <Th className="hidden md:table-cell">Source</Th>
          </tr>
        </thead>
        <tbody>
          {items.map((r) => (
            <Tr key={r.id} data-testid="history-row">
              <Td className="max-w-0 min-w-36 sm:max-w-none">
                <Link href={`/review/${r.taskId}/${r.studentId}?view=1`} className="block truncate font-medium hover:underline">
                  {r.studentName}
                </Link>
                <span className="block truncate font-mono text-xs text-ink-3">
                  {r.studentCode ?? "no code"}
                  <span className="sm:hidden">
                    {" · "}
                    {r.taskTitle} · {when(r.gradedAt)}
                  </span>
                </span>
              </Td>
              <Td className="hidden whitespace-nowrap sm:table-cell">{r.taskTitle}</Td>
              <Td className="text-right whitespace-nowrap">
                <span className="font-mono font-semibold tabular-nums">{fmtGrade(r.grade)}</span>
                {!r.latest && <span className="block text-xs text-ink-3">earlier</span>}
              </Td>
              <Td className="hidden font-mono text-xs whitespace-nowrap text-ink-2 sm:table-cell">{when(r.gradedAt)}</Td>
              {all && <Td className="hidden max-w-48 truncate text-ink-2 md:table-cell">{r.graderName}</Td>}
              <Td className="hidden md:table-cell">
                <span className="inline-flex h-[var(--chip-h)] items-center rounded-[var(--chip-radius)] border border-rule bg-sunken px-1.5 text-xs whitespace-nowrap text-ink-2">
                  {SOURCE[r.source]}
                </span>
              </Td>
            </Tr>
          ))}
        </tbody>
      </Table>
      {items.length === 0 && <p className="px-5 py-6 text-[0.8125rem] text-ink-2">No past grading matches these filters.</p>}
      {total > 0 && <Pager params={params} total={total} page={page} pageSize={pageSize} />}
    </div>
  );
}
