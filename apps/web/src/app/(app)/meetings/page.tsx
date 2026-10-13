import { eq } from "drizzle-orm";
import { CalendarCheck, Mail, Plus, Search } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Table, Td, Th, Tr } from "@/components/data/DataTable";
import { PageHeader } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { StatusChip } from "@/components/status/StatusChip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { requireUser } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { users } from "@/lib/db/schema";
import { tallinnDateInputValue } from "@/lib/format";
import { groupsOf, studentsInGroups } from "@/lib/meetings/access";
import { dayLabel, weekStart } from "@/lib/meetings/dates";
import { mailtoFor, meetingSubject } from "@/lib/meetings/mailto";
import { absenceDays, courseMeetings, statsOf } from "@/lib/meetings/queries";
import { cn } from "@/lib/utils";
import { courseLabel, currentCourse } from "../_lib/context";
import { type AbsenceMail, EmailMenu } from "./EmailMenu";
import { MeetingsTabs } from "./MeetingsTabs";

const FILTERS = [
  { key: "all", label: "All" },
  { key: "not-met", label: "Not met this week" },
  { key: "absent", label: "Absent last time" },
] as const;
type Filter = (typeof FILTERS)[number]["key"];

export const metadata: Metadata = { title: "Meetings" };

const scoreText = (v: number | null) => (v === null ? "—" : (Math.round(v * 10) / 10).toString());

export default async function MeetingsPage({ searchParams }: PageProps<"/meetings">) {
  const user = await requireUser();
  const isAdmin = user.role === "admin";
  const course = await currentCourse();
  const tabs = isAdmin ? <MeetingsTabs active="mine" /> : null;
  if (!course) {
    return (
      <>
        <PageHeader title="Meetings" description="Weekly meetings with the students of your Moodle group." />
        {tabs}
        <EmptyState icon={CalendarCheck} title="No course added yet">
          The students come from Moodle when a course is added.
        </EmptyState>
      </>
    );
  }
  const params = await searchParams;
  const db = getDb();
  const staff = isAdmin ? db.select({ id: users.id, name: users.fullName }).from(users).where(eq(users.active, true)).all().sort((a, b) => a.name.localeCompare(b.name)) : [];
  const wanted = Number(params.grader);
  const graderId = isAdmin && staff.some((s) => s.id === wanted) ? wanted : user.id;
  const viewingOther = graderId !== user.id;
  const graderName = staff.find((s) => s.id === graderId)?.name ?? user.fullName;
  const groups = groupsOf(db, course.id, graderId);
  const roster = studentsInGroups(db, course.id, groups);
  const rows = roster.length > 0 ? courseMeetings(db, course.id, { studentIds: roster.map((s) => s.id) }) : [];
  const stats = statsOf(rows);
  const today = tallinnDateInputValue(new Date());
  const monday = weekStart(today);
  const q = String(params.q ?? "").trim().toLowerCase();
  const filter: Filter = FILTERS.find((f) => f.key === params.filter)?.key ?? "all";
  const matches = (f: Filter, id: number) => {
    const last = stats.get(id)?.last ?? null;
    if (f === "not-met") return !last || last.date < monday;
    if (f === "absent") return last !== null && !last.attended;
    return true;
  };
  const counts = Object.fromEntries(FILTERS.map((f) => [f.key, roster.filter((s) => matches(f.key, s.id)).length])) as Record<Filter, number>;
  const shown = roster.filter((s) => matches(filter, s.id) && (!q || s.fullName.toLowerCase().includes(q) || (s.code ?? "").includes(q)));
  const subject = meetingSubject(course.name);
  const byId = new Map(roster.map((s) => [s.id, s]));
  const absences: AbsenceMail[] = absenceDays(rows).map((d) => ({
    label: dayLabel(d.date),
    count: d.studentIds.length,
    mail: mailtoFor({ bcc: d.studentIds.map((id) => byId.get(id)?.email ?? ""), subject }),
  }));
  const withEmail = roster.filter((s) => s.email);
  const href = (f: Filter) => {
    const query = new URLSearchParams({ ...(viewingOther ? { grader: String(graderId) } : {}), ...(q ? { q } : {}), ...(f === "all" ? {} : { filter: f }) }).toString();
    return query ? `/meetings?${query}` : "/meetings";
  };
  const whose = viewingOther ? `${graderName}'s` : "your";
  const description = groups.length > 0 ? `${courseLabel(course)} · ${groups.map((g) => g.name).join(", ")} · ${roster.length} students` : `${courseLabel(course)} · weekly meetings with ${whose} Moodle group`;

  return (
    <>
      <PageHeader
        title="Meetings"
        description={description}
        actions={roster.length > 0 && <EmailMenu all={mailtoFor({ bcc: withEmail.map((s) => s.email!), subject })} missing={roster.length - withEmail.length} absences={absences} />}
      />
      {tabs}
      {isAdmin && (
        <form className="flex flex-wrap items-center gap-2 border-b border-rule px-5 py-2.5" aria-label="Show a TA's students">
          <label htmlFor="grader" className="text-[0.8125rem] text-ink-2">
            Students of
          </label>
          <NativeSelect id="grader" name="grader" defaultValue={String(graderId)} className="w-56">
            {staff.map((s) => (
              <option key={s.id} value={s.id}>
                {s.id === user.id ? `${s.name} (you)` : s.name}
              </option>
            ))}
          </NativeSelect>
          <Button type="submit" variant="outline" size="sm">
            Show
          </Button>
        </form>
      )}
      {groups.length === 0 ? (
        <EmptyState icon={CalendarCheck} title={viewingOther ? `No group linked to ${graderName}` : "No group linked to you yet"}>
          {isAdmin ? (
            <>
              Link Moodle groups to TAs under <Link href="/meetings/groups" className="text-accent hover:underline">Groups</Link>. Groups named after a TA are
              linked on the next Moodle sync.
            </>
          ) : (
            "Your students appear here once your Moodle group is linked to you. An admin links groups under Meetings → Groups."
          )}
        </EmptyState>
      ) : roster.length === 0 ? (
        <EmptyState icon={CalendarCheck} title="No students in this group">
          Only participants whose only Moodle role is student are listed.
        </EmptyState>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3 px-5 py-3">
            <form role="search">
              {viewingOther && <input type="hidden" name="grader" value={graderId} />}
              {filter !== "all" && <input type="hidden" name="filter" value={filter} />}
              <div className="relative w-72 max-w-full">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
                <Input name="q" defaultValue={q} aria-label="Find a student" placeholder="Find student or code" className="h-8 pl-8" />
              </div>
            </form>
            <nav aria-label="Filter students" className="flex flex-wrap gap-1.5">
              {FILTERS.map((f) => (
                <Link
                  key={f.key}
                  href={href(f.key)}
                  aria-current={filter === f.key ? "page" : undefined}
                  className={cn(
                    "inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors",
                    filter === f.key ? "border-accent bg-accent-soft text-ink" : "border-rule text-ink-2 hover:border-rule-strong hover:text-ink",
                  )}
                >
                  {f.label} <span className="font-mono">{counts[f.key]}</span>
                </Link>
              ))}
            </nav>
          </div>
          <div className="border-t border-rule bg-surface">
            <Table aria-label="Students">
              <thead>
                <tr>
                  <Th>Student</Th>
                  <Th>Last meeting</Th>
                  <Th className="text-right">Attended</Th>
                  <Th className="text-right">Avg score</Th>
                  <Th>Last task</Th>
                  <Th className="text-right">
                    <span className="sr-only">Actions</span>
                  </Th>
                </tr>
              </thead>
              <tbody>
                {shown.map((s) => {
                  const st = stats.get(s.id);
                  const mail = s.email ? mailtoFor({ to: [s.email], subject, body: `Hi ${s.firstName ?? s.fullName},\n\n` }) : null;
                  return (
                    <Tr key={s.id}>
                      <Td className="whitespace-nowrap">
                        <Link href={`/meetings/${s.id}`} className="font-medium hover:underline">
                          {s.fullName}
                        </Link>
                        <span className="ml-2 font-mono text-xs text-ink-3">{s.code ?? "no code"}</span>
                      </Td>
                      <Td className="whitespace-nowrap">
                        {st?.last ? (
                          <span className="inline-flex items-center gap-2">
                            <span className="font-mono text-xs">{dayLabel(st.last.date)}</span>
                            <StatusChip status={st.last.attended ? "pass" : "missing"} label={st.last.attended ? "Attended" : "Absent"} />
                          </span>
                        ) : (
                          <span className="text-ink-3">not met yet</span>
                        )}
                      </Td>
                      <Td className="text-right font-mono">{st ? `${st.attended}/${st.meetings}` : "—"}</Td>
                      <Td className="text-right font-mono">{scoreText(st?.avgScore ?? null)}</Td>
                      <Td className="text-ink-2">{st?.last ? (st.last.taskTitle ?? "General") : "—"}</Td>
                      <Td className="text-right whitespace-nowrap">
                        <span className="inline-flex gap-1.5">
                          {mail && (
                            <Button asChild variant="ghost" size="sm">
                              <a href={mail.href} aria-label={`Email ${s.fullName}`}>
                                <Mail aria-hidden /> Email
                              </a>
                            </Button>
                          )}
                          <Button asChild variant="outline" size="sm">
                            <Link href={`/meetings/${s.id}?new=1`} aria-label={`Log a meeting with ${s.fullName}`}>
                              <Plus aria-hidden /> Log meeting
                            </Link>
                          </Button>
                        </span>
                      </Td>
                    </Tr>
                  );
                })}
              </tbody>
            </Table>
            {shown.length === 0 && <p className="px-5 py-6 text-[0.8125rem] text-ink-2">No students match.</p>}
          </div>
        </>
      )}
    </>
  );
}
