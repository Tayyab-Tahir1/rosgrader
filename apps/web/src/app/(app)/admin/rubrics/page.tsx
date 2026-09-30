import { ClipboardList, Eye, FileSpreadsheet, PencilLine } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Table, Td, Th, Tr } from "@/components/data/DataTable";
import { VersionStatus } from "@/components/rubric/VersionStatus";
import { PageHeader } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { formatDateTime } from "@/lib/format";
import { listPublishedVersions, listRubrics, listTaskBriefs } from "@/lib/rubrics/repo";
import { createRubricAction, duplicateAction, importGoogleAction } from "./actions";
import { NewRubricDialog } from "./NewRubricDialog";

export const metadata: Metadata = { title: "Grading sheets" };

export default async function RubricsPage({ searchParams }: PageProps<"/admin/rubrics">) {
  const admin = await requireAdmin();
  const { error } = await searchParams;
  const db = getDb();
  const actor = actorOf(admin);
  const rubrics = listRubrics(db, actor);
  const tasks = listTaskBriefs(db, actor);
  const versions = listPublishedVersions(db, actor);
  return (
    <>
      <PageHeader
        title="Grading sheets"
        description="Native rubrics per task: sections, criteria, points, pictures and short videos. Publishing freezes a version; grades keep the version they were given with."
        actions={<NewRubricDialog tasks={tasks} versions={versions} actions={{ create: createRubricAction, importForm: importGoogleAction, duplicate: duplicateAction }} />}
      />
      {typeof error === "string" && (
        <p role="alert" className="mx-5 mt-4 rounded-[var(--panel-radius)] bg-fail-bg px-3 py-2 text-xs text-fail">
          {error}
        </p>
      )}
      {rubrics.length === 0 ? (
        <EmptyState icon={ClipboardList} title="No grading sheets yet">
          Start a blank sheet, import a task&apos;s Google Form (structure, Numeric-tab points and pictures), or duplicate one from another course.
        </EmptyState>
      ) : (
        <Table aria-label="Grading sheets">
          <thead>
            <tr>
              <Th>Sheet</Th>
              <Th>Task</Th>
              <Th>Source</Th>
              <Th>Latest</Th>
              <Th>Grading with</Th>
              <Th>Updated</Th>
              <Th>
                <span className="sr-only">Actions</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {rubrics.map((r) => (
              <Tr key={r.id} data-testid={`rubric-row-${r.id}`}>
                <Td className="max-w-80 font-medium">
                  <Link href={`/admin/rubrics/${r.id}/edit`} className="hover:text-accent hover:underline">
                    {r.title}
                  </Link>
                </Td>
                <Td className="text-ink-2">{r.taskTitle ? `${r.courseName ? `${r.courseName} · ` : ""}${r.taskTitle}` : <span className="text-ink-3">—</span>}</Td>
                <Td className="text-ink-2">
                  {r.source === "google_form" ? (
                    <span className="inline-flex items-center gap-1">
                      <FileSpreadsheet className="size-3.5" aria-hidden /> Google Form
                    </span>
                  ) : (
                    "Built here"
                  )}
                </Td>
                <Td>
                  <VersionStatus status={r.latest.status} version={r.latest.version} />
                </Td>
                <Td className="text-ink-2">
                  {r.assignedTo.length > 0 ? r.assignedTo.map((a) => `${a.taskTitle} (v${a.version})`).join(", ") : r.published ? <span className="text-ink-3">not assigned</span> : <span className="text-ink-3">—</span>}
                </Td>
                <Td className="whitespace-nowrap text-ink-2">{formatDateTime(r.updatedAt)}</Td>
                <Td className="whitespace-nowrap">
                  <span className="flex items-center gap-3">
                    <Link href={`/admin/rubrics/${r.id}/edit`} className="inline-flex items-center gap-1 text-accent hover:underline">
                      <PencilLine className="size-3.5" aria-hidden /> {r.latest.status === "draft" ? "Edit" : "Open"}
                    </Link>
                    <Link href={`/admin/rubrics/${r.id}/preview?v=${r.latest.id}`} className="inline-flex items-center gap-1 text-ink-2 hover:text-ink hover:underline">
                      <Eye className="size-3.5" aria-hidden /> Preview
                    </Link>
                  </span>
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
    </>
  );
}
