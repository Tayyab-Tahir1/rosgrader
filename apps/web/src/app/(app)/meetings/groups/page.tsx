import { eq } from "drizzle-orm";
import { UsersRound } from "lucide-react";
import type { Metadata } from "next";
import { Table, Td, Th, Tr } from "@/components/data/DataTable";
import { PageHeader } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { users } from "@/lib/db/schema";
import { listGroups } from "@/lib/meetings/groups";
import { courseLabel, currentCourse } from "../../_lib/context";
import { MeetingsTabs } from "../MeetingsTabs";
import { setGroupGraderAction } from "./actions";
import { GroupGraderForm } from "./GroupGraderForm";

export const metadata: Metadata = { title: "Meeting groups" };

const SOURCE = { member: "matched: the TA is in the group", name: "matched by the group's name", admin: "set by an admin" } as const;

export default async function MeetingGroupsPage() {
  const admin = await requireAdmin();
  const course = await currentCourse();
  const header = <PageHeader title="Meetings" description={course ? `${courseLabel(course)} · Moodle groups and their TAs` : undefined} />;
  if (!course) {
    return (
      <>
        {header}
        <MeetingsTabs active="groups" />
        <EmptyState icon={UsersRound} title="No course added yet">
          Groups come from Moodle when a course is added.
        </EmptyState>
      </>
    );
  }
  const db = getDb();
  const groups = listGroups(db, actorOf(admin), course.id);
  const staff = db.select({ id: users.id, name: users.fullName }).from(users).where(eq(users.active, true)).all().sort((a, b) => a.name.localeCompare(b.name));
  return (
    <>
      {header}
      <MeetingsTabs active="groups" />
      {groups.length === 0 ? (
        <EmptyState icon={UsersRound} title="No Moodle groups yet">
          Groups are read on each Moodle sync, from the course&apos;s participants. If the course has groups and none show up here, the Moodle
          connection can&apos;t see them: check the admin&apos;s course role in Moodle.
        </EmptyState>
      ) : (
        <>
          <p className="max-w-[80ch] px-5 py-3 text-[0.8125rem] text-ink-2">
            Each group&apos;s students are on its TA&apos;s Meetings list. A group named after a TA, or with one TA as a member, is matched on each Moodle sync;
            a TA set here is kept.
          </p>
          <div className="border-t border-rule bg-surface">
            <Table aria-label="Moodle groups">
              <thead>
                <tr>
                  <Th>Moodle group</Th>
                  <Th className="text-right">Students</Th>
                  <Th>Teachers in Moodle</Th>
                  <Th>TA</Th>
                  <Th>How</Th>
                </tr>
              </thead>
              <tbody>
                {groups.map((g) => (
                  <Tr key={g.id}>
                    <Td className="font-medium whitespace-nowrap">{g.name}</Td>
                    <Td className="text-right font-mono">{g.students}</Td>
                    <Td className="text-ink-2">{g.teachers.join(", ") || "—"}</Td>
                    <Td>
                      <GroupGraderForm groupId={g.id} groupName={g.name} graderId={g.graderId} staff={staff} action={setGroupGraderAction} />
                    </Td>
                    <Td className="text-xs text-ink-2">{g.mappedBy ? SOURCE[g.mappedBy] : <span className="text-warn">no TA yet</span>}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </div>
        </>
      )}
    </>
  );
}
