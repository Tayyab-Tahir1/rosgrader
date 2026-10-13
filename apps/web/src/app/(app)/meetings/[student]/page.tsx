import { and, eq, inArray, isNull } from "drizzle-orm";
import { ArrowLeft, CalendarCheck, Mail } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { Button } from "@/components/ui/button";
import { actorOf, requireUser } from "@/lib/auth/server";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { moodleGroupMembers, moodleGroups, students, tasks, users } from "@/lib/db/schema";
import { tallinnDateInputValue } from "@/lib/format";
import { assertMeetingAccess, canEditMeeting } from "@/lib/meetings/access";
import { dayLabel, weekLabel } from "@/lib/meetings/dates";
import { mailtoFor, meetingSubject } from "@/lib/meetings/mailto";
import { studentMeetings } from "@/lib/meetings/queries";
import { courseTasks, currentCourse } from "../../_lib/context";
import { relative } from "../../_lib/view";
import { type MeetingItem, StudentMeetings } from "./StudentMeetings";

export const metadata: Metadata = { title: "Student meetings" };

export default async function StudentMeetingsPage({ params, searchParams }: PageProps<"/meetings/[student]">) {
  const user = await requireUser();
  const course = await currentCourse();
  const { student } = await params;
  const studentId = Number(student);
  if (!course || !/^\d{1,9}$/.test(student)) notFound();
  const db = getDb();
  const actor = actorOf(user);
  try {
    assertMeetingAccess(db, actor, course.id, studentId);
  } catch (error) {
    if (error instanceof DomainError) notFound();
    if (!(error instanceof AccessDeniedError)) throw error;
    return (
      <>
        <PageHeader title="Meetings" />
        <EmptyState icon={CalendarCheck} title="This student is not in your group" action={<Link href="/meetings" className="text-accent hover:underline">Back to my students</Link>}>
          You see the meetings of the students in your Moodle group.
        </EmptyState>
      </>
    );
  }
  const s = db.select().from(students).where(eq(students.id, studentId)).get()!;
  const groupRows = db
    .select({ name: moodleGroups.name, ta: users.fullName })
    .from(moodleGroupMembers)
    .innerJoin(moodleGroups, eq(moodleGroups.id, moodleGroupMembers.groupId))
    .leftJoin(users, eq(users.id, moodleGroups.graderId))
    .where(and(eq(moodleGroupMembers.studentId, studentId), eq(moodleGroupMembers.kind, "student"), eq(moodleGroups.courseId, course.id), isNull(moodleGroups.removedAt)))
    .all();
  const now = new Date();
  const meetings: MeetingItem[] = studentMeetings(db, course.id, studentId).map((m) => ({
    id: m.id,
    meetingDate: m.meetingDate,
    taskId: m.taskId,
    attended: m.attended,
    score: m.score,
    notes: m.notes,
    files: m.files,
    dayLabel: dayLabel(m.meetingDate),
    week: weekLabel(m.meetingDate),
    taskTitle: m.taskTitle,
    graderName: m.graderName,
    edited: m.updatedAt.getTime() !== m.createdAt.getTime() ? `edited ${relative(m.updatedAt, now)}${m.updatedByName !== m.graderName ? ` by ${m.updatedByName}` : ""}` : null,
    canEdit: canEditMeeting(actor, m),
  }));
  const taskIds = new Set(meetings.map((m) => m.taskId).filter((id): id is number => id !== null));
  const live = courseTasks(course.id);
  // a task removed from Moodle stays selectable on the meetings that already name it
  const removed = taskIds.size > 0 ? db.select().from(tasks).where(inArray(tasks.id, [...taskIds])).all().filter((t) => t.removedAt) : [];
  const taskOptions = [...live.map((t) => ({ id: t.id, title: t.title })), ...removed.map((t) => ({ id: t.id, title: `${t.title} (removed)` }))];
  const subject = meetingSubject(course.name);
  const mail = s.email ? mailtoFor({ to: [s.email], subject, body: `Hi ${s.firstName ?? s.fullName},\n\n` }) : null;
  const sp = await searchParams;
  // the group is usually named after its TA: name the TA only when that adds something
  const ta = [...new Set(groupRows.filter((g) => g.ta && g.ta !== g.name).map((g) => g.ta))].join(", ");

  return (
    <>
      <PageHeader
        title={s.fullName}
        description={
          <>
            <span className="font-mono">{s.code ?? "no code"}</span>
            {s.email && ` · ${s.email}`}
            {groupRows.length > 0 && ` · ${groupRows.map((g) => g.name).join(", ")}`}
            {ta && ` · TA ${ta}`}
          </>
        }
        actions={
          <>
            <Button asChild variant="ghost" size="sm">
              <Link href="/meetings">
                <ArrowLeft aria-hidden /> My students
              </Link>
            </Button>
            {mail && (
              <Button asChild variant="outline" size="sm">
                <a href={mail.href} data-testid="email-student">
                  <Mail aria-hidden /> Email {s.firstName ?? s.fullName}
                </a>
              </Button>
            )}
          </>
        }
      />
      {course.status === "archived" && <p className="mx-5 mt-4 text-[0.8125rem] text-ink-2">This course is archived: its meetings are read-only.</p>}
      <StudentMeetings
        studentId={studentId}
        studentName={s.fullName}
        meetings={meetings}
        tasks={taskOptions}
        today={tallinnDateInputValue(now)}
        writable={course.status !== "archived"}
        openNew={sp.new === "1"}
      />
    </>
  );
}
