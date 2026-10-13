import { eq } from "drizzle-orm";
import { CalendarCheck, Download, Paperclip } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Table, Td, Th, Tr } from "@/components/data/DataTable";
import { PageHeader } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { StatusChip } from "@/components/status/StatusChip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { requireAdmin } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { users } from "@/lib/db/schema";
import { dayLabel, weekLabel } from "@/lib/meetings/dates";
import { courseLabel, courseTasks, currentCourse } from "../../_lib/context";
import { MeetingsTabs } from "../MeetingsTabs";
import { filterQuery, parseFilters } from "./filters";
import { allMeetingsModel } from "./model";

export const metadata: Metadata = { title: "All meetings" };

const avg = (v: number | null) => (v === null ? "—" : (Math.round(v * 10) / 10).toString());
const pct = (part: number, whole: number) => (whole === 0 ? "—" : `${Math.round((part / whole) * 100)} %`);
const LIMIT = 500;

export default async function AllMeetingsPage({ searchParams }: PageProps<"/meetings/all">) {
  await requireAdmin();
  const course = await currentCourse();
  if (!course) {
    return (
      <>
        <PageHeader title="Meetings" />
        <MeetingsTabs active="all" />
        <EmptyState icon={CalendarCheck} title="No course added yet">
          Meetings are logged per course.
        </EmptyState>
      </>
    );
  }
  const db = getDb();
  const params = await searchParams;
  const filters = parseFilters(params);
  const model = allMeetingsModel(db, course.id, filters);
  const staff = db.select({ id: users.id, name: users.fullName }).from(users).where(eq(users.active, true)).all().sort((a, b) => a.name.localeCompare(b.name));
  const tasks = courseTasks(course.id);
  const query = filterQuery(filters);
  const rows = model.meetings.slice(0, LIMIT);
  const attended = model.meetings.filter((m) => m.attended).length;

  return (
    <>
      <PageHeader
        title="Meetings"
        description={`${courseLabel(course)} · ${model.meetings.length} meetings · ${pct(attended, model.meetings.length)} attended`}
        actions={
          <Button asChild variant="outline" size="sm">
            <a href={`/meetings/all/export.xlsx${query ? `?${query}` : ""}`} data-testid="export-meetings" download>
              <Download aria-hidden /> Export to Excel
            </a>
          </Button>
        }
      />
      <MeetingsTabs active="all" />

      {model.graders.length > 0 && (
        <section aria-labelledby="ta-summary" className="border-b border-rule">
          <h2 id="ta-summary" className="sr-only">
            TAs
          </h2>
          <Table aria-label="TAs">
            <thead>
              <tr>
                <Th>TA</Th>
                <Th>Group</Th>
                <Th className="text-right">Students</Th>
                <Th className="text-right">Meetings</Th>
                <Th className="text-right">Attended</Th>
                <Th className="text-right">Avg score</Th>
                <Th className="text-right">Not met in 7 days</Th>
              </tr>
            </thead>
            <tbody>
              {model.graders.map((g) => (
                <Tr key={g.graderId}>
                  <Td className="font-medium whitespace-nowrap">
                    <Link href={`/meetings?grader=${g.graderId}`} className="hover:underline">
                      {g.graderName}
                    </Link>
                  </Td>
                  <Td className="text-ink-2">{g.groups.join(", ") || "—"}</Td>
                  <Td className="text-right font-mono">{g.students}</Td>
                  <Td className="text-right font-mono">{g.meetings}</Td>
                  <Td className="text-right font-mono">{pct(g.attended, g.meetings)}</Td>
                  <Td className="text-right font-mono">{avg(g.avgScore)}</Td>
                  <Td className={g.notMetRecently > 0 ? "text-right font-mono text-warn" : "text-right font-mono"}>{g.notMetRecently}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </section>
      )}

      <form className="flex flex-wrap items-end gap-3 px-5 py-3" aria-label="Filter meetings">
        <label className="grid gap-1 text-xs text-ink-2">
          TA
          <NativeSelect name="grader" defaultValue={filters.graderId?.toString() ?? ""} className="w-48">
            <option value="">Everyone</option>
            {staff.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </NativeSelect>
        </label>
        <label className="grid gap-1 text-xs text-ink-2">
          Task
          <NativeSelect name="task" defaultValue={filters.task?.toString() ?? ""} className="w-44">
            <option value="">Any task</option>
            <option value="general">General / other</option>
            {tasks.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title}
              </option>
            ))}
          </NativeSelect>
        </label>
        <label className="grid gap-1 text-xs text-ink-2">
          Attendance
          <NativeSelect name="attended" defaultValue={filters.attended === undefined ? "" : filters.attended ? "yes" : "no"} className="w-36">
            <option value="">Any</option>
            <option value="yes">Attended</option>
            <option value="no">Absent</option>
          </NativeSelect>
        </label>
        <label className="grid gap-1 text-xs text-ink-2">
          From
          <Input type="date" name="from" defaultValue={filters.from ?? ""} className="w-40" />
        </label>
        <label className="grid gap-1 text-xs text-ink-2">
          To
          <Input type="date" name="to" defaultValue={filters.to ?? ""} className="w-40" />
        </label>
        <label className="grid gap-1 text-xs text-ink-2">
          Student
          <Input name="q" defaultValue={filters.q ?? ""} placeholder="Name or code" className="w-44" />
        </label>
        <Button type="submit" variant="outline">
          Apply
        </Button>
        {query && (
          <Button asChild variant="ghost">
            <Link href="/meetings/all">Clear</Link>
          </Button>
        )}
      </form>

      {model.meetings.length === 0 ? (
        <EmptyState icon={CalendarCheck} title={query ? "No meetings match" : "No meetings logged yet"}>
          {query ? "Change or clear the filters." : "TAs log meetings from Meetings → their students."}
        </EmptyState>
      ) : (
        <div className="border-t border-rule bg-surface">
          <Table aria-label="Meetings">
            <thead>
              <tr>
                <Th>Date</Th>
                <Th>TA</Th>
                <Th>Student</Th>
                <Th>Task</Th>
                <Th>Attendance</Th>
                <Th className="text-right">Score</Th>
                <Th>Comments</Th>
                <Th className="text-right">
                  <span className="sr-only">Attachments</span>
                </Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((m) => (
                <Tr key={m.id}>
                  <Td className="font-mono text-xs whitespace-nowrap">
                    {dayLabel(m.meetingDate)} <span className="text-ink-3">{weekLabel(m.meetingDate)}</span>
                  </Td>
                  <Td className="whitespace-nowrap">{m.graderName}</Td>
                  <Td className="whitespace-nowrap">
                    <Link href={`/meetings/${m.studentId}`} className="font-medium hover:underline">
                      {m.studentName}
                    </Link>
                    <span className="ml-2 font-mono text-xs text-ink-3">{m.studentCode ?? ""}</span>
                  </Td>
                  <Td className="text-ink-2">{m.taskTitle ?? "General"}</Td>
                  <Td>
                    <StatusChip status={m.attended ? "pass" : "missing"} label={m.attended ? "Attended" : "Absent"} />
                  </Td>
                  <Td className="text-right font-mono">{m.score ?? "—"}</Td>
                  <Td className="max-w-[40ch] text-ink-2">
                    <span className="line-clamp-2" title={m.notes.join("\n\n")}>
                      {m.notes[0] ?? "—"}
                      {m.notes.length > 1 && <span className="text-ink-3"> (+{m.notes.length - 1})</span>}
                    </span>
                  </Td>
                  <Td className="text-right font-mono text-xs text-ink-3">
                    {m.files.length > 0 && (
                      <span className="inline-flex items-center gap-1" title={m.files.map((f) => f.name).join(", ")}>
                        <Paperclip className="size-3.5" aria-label="Attachments" /> {m.files.length}
                      </span>
                    )}
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
          {model.meetings.length > LIMIT && (
            <p className="px-5 py-3 text-[0.8125rem] text-ink-2">
              Showing the newest {LIMIT} of {model.meetings.length}. The Excel export has all of them.
            </p>
          )}
        </div>
      )}
    </>
  );
}
