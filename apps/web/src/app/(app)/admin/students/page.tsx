import { eq } from "drizzle-orm";
import { GraduationCap, Search, TriangleAlert } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Table, Td, Th, Tr } from "@/components/data/DataTable";
import { PageHeader } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { Input } from "@/components/ui/input";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { courseStudents, students } from "@/lib/db/schema";
import { courseOverview } from "@/lib/grades/overview";
import { courseLabel, currentCourse } from "../../_lib/context";

export const metadata: Metadata = { title: "Students" };

export default async function StudentsPage({ searchParams }: PageProps<"/admin/students">) {
  const admin = await requireAdmin();
  const course = await currentCourse();
  if (!course) {
    return (
      <>
        <PageHeader title="Students" description="Roster, student codes and each student's history across tasks." />
        <EmptyState icon={GraduationCap} title="No course added yet">
          The roster comes from Moodle when a course is added.
        </EmptyState>
      </>
    );
  }
  const q = String((await searchParams).q ?? "").trim().toLowerCase();
  const db = getDb();
  const o = courseOverview(db, actorOf(admin), course.id);
  const meta = new Map(
    db
      .select({ id: students.id, email: students.email, codeSource: students.codeSource, codeConflict: students.codeConflict })
      .from(courseStudents)
      .innerJoin(students, eq(students.id, courseStudents.studentId))
      .where(eq(courseStudents.courseId, course.id))
      .all()
      .map((s) => [s.id, s]),
  );
  const rows = o.rows.filter((r) => !q || r.student.name.toLowerCase().includes(q) || (r.student.code ?? "").toLowerCase().includes(q));
  return (
    <>
      <PageHeader title="Students" description={`${courseLabel(course)} · ${o.rows.length} students. Open a student for their timeline.`} />
      <form className="px-5 py-3" role="search">
        <div className="relative w-72">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
          <Input name="q" defaultValue={q} aria-label="Find a student" placeholder="Find student or code" className="h-8 pl-8" />
        </div>
      </form>
      <div className="border-t border-rule bg-surface">
        <Table aria-label="Students">
          <thead>
            <tr>
              <Th>Student</Th>
              <Th>Code</Th>
              <Th>Email</Th>
              <Th className="text-right">Submitted</Th>
              <Th className="text-right">Graded</Th>
              <Th className="text-right">Late</Th>
              <Th>Needs attention</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const m = meta.get(r.student.id);
              const dropped = r.cells.filter((c) => c.dropped).length;
              return (
                <Tr key={r.student.id}>
                  <Td className="font-medium whitespace-nowrap">
                    <Link href={`/admin/students/${r.student.id}`} className="hover:underline">
                      {r.student.name}
                    </Link>
                  </Td>
                  <Td className="font-mono text-xs">
                    {r.student.code ?? "—"} <span className="text-ink-3">{m?.codeSource ?? ""}</span>
                  </Td>
                  <Td className="text-ink-2">{m?.email ?? "—"}</Td>
                  <Td className="text-right font-mono">{r.cells.filter((c) => c.status !== "missing").length}</Td>
                  <Td className="text-right font-mono">{r.cells.filter((c) => c.status === "graded").length}</Td>
                  <Td className="text-right font-mono">{r.cells.filter((c) => c.late).length}</Td>
                  <Td className="text-xs">
                    {m?.codeConflict && (
                      <span className="mr-2 inline-flex items-center gap-1 text-warn" title={m.codeConflict}>
                        <TriangleAlert className="size-3.5" aria-hidden /> code conflict
                      </span>
                    )}
                    {dropped > 0 && <span className="text-warn">dropped — needs reassignment</span>}
                  </Td>
                </Tr>
              );
            })}
          </tbody>
        </Table>
      </div>
    </>
  );
}
