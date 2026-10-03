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
import { cn } from "@/lib/utils";
import { courseLabel, currentCourse } from "../../_lib/context";
import { setStudentCodeAction } from "./actions";
import { CodeEditor } from "./CodeEditor";

const FILTERS = [
  { key: "all", label: "All" },
  { key: "missing", label: "Missing code" },
  { key: "conflict", label: "Conflict" },
] as const;
type Filter = (typeof FILTERS)[number]["key"];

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
  const params = await searchParams;
  const q = String(params.q ?? "").trim().toLowerCase();
  const filter: Filter = FILTERS.find((f) => f.key === params.filter)?.key ?? "all";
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
  const matches = (f: Filter, r: (typeof o.rows)[number]) =>
    f === "all" || (f === "missing" ? !r.student.code : Boolean(meta.get(r.student.id)?.codeConflict));
  const counts = Object.fromEntries(FILTERS.map((f) => [f.key, o.rows.filter((r) => matches(f.key, r)).length])) as Record<Filter, number>;
  const rows = o.rows.filter(
    (r) => matches(filter, r) && (!q || r.student.name.toLowerCase().includes(q) || (r.student.code ?? "").toLowerCase().includes(q)),
  );
  const href = (f: Filter) => {
    const query = new URLSearchParams({ ...(q ? { q } : {}), ...(f === "all" ? {} : { filter: f }) }).toString();
    return query ? `/admin/students?${query}` : "/admin/students";
  };
  return (
    <>
      <PageHeader title="Students" description={`${courseLabel(course)} · ${o.rows.length} students. Open a student for their timeline.`} />
      <div className="flex flex-wrap items-center gap-3 px-5 py-3">
        <form role="search">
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
                f.key !== "all" && counts[f.key] > 0 && filter !== f.key && "text-warn",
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
                  <Td className="whitespace-nowrap">
                    <CodeEditor studentId={r.student.id} studentName={r.student.name} code={r.student.code} source={m?.codeSource ?? null} action={setStudentCodeAction} />
                  </Td>
                  <Td className="text-ink-2">{m?.email ?? "—"}</Td>
                  <Td className="text-right font-mono">{r.cells.filter((c) => c.status !== "missing").length}</Td>
                  <Td className="text-right font-mono">{r.cells.filter((c) => c.status === "graded").length}</Td>
                  <Td className="text-right font-mono">{r.cells.filter((c) => c.late).length}</Td>
                  <Td className="text-xs">
                    {m?.codeConflict && (
                      <span className="mr-2 inline-flex items-start gap-1 text-warn" data-testid="code-conflict">
                        <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden /> Code conflict: {m.codeConflict}
                      </span>
                    )}
                    {!r.student.code && <span className="mr-2 text-ink-3">no code yet</span>}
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
