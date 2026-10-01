import { ArrowDownUp, ScanSearch } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Table, Td, Th, Tr } from "@/components/data/DataTable";
import { PageHeader } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { StatusChip } from "@/components/status/StatusChip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { loadTask } from "@/lib/allocation/access";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { type SimilaritySide, similarityPairs } from "@/lib/grades/similarity";
import { notFoundOn, taskIdParam } from "../../../_lib/context";
import { TaskTabs } from "../../tasks/[task]/TaskTabs";
import { saveThresholdsAction } from "./actions";

export const metadata: Metadata = { title: "Similarity" };

const SORTS = { score: "Score", a: "Student", grader: "Grader" } as const;

function Side({ s, taskId }: { s: SimilaritySide; taskId: number }) {
  return (
    <span className="block">
      <Link href={`/review/${taskId}/${s.studentId}?view=1`} className="font-medium hover:underline">
        {s.name}
      </Link>{" "}
      <span className="font-mono text-xs text-ink-3">{s.code}</span>
      <span className="block text-xs text-ink-2">
        {s.grader ? `${s.graded ? "graded by" : "with"} ${s.grader}` : "not assigned"}
      </span>
    </span>
  );
}

export default async function SimilarityPage({ params, searchParams }: PageProps<"/admin/similarity/[task]">) {
  const admin = await requireAdmin();
  const taskId = taskIdParam((await params).task);
  const sp = await searchParams;
  let task;
  let data;
  try {
    task = loadTask(getDb(), taskId);
    data = similarityPairs(getDb(), actorOf(admin), taskId);
  } catch (error) {
    notFoundOn(error);
  }
  const sort = (Object.keys(SORTS) as (keyof typeof SORTS)[]).find((k) => k === sp.sort) ?? "score";
  const pairs = [...data.pairs].sort((p, q) =>
    sort === "a" ? p.a.name.localeCompare(q.a.name, "en", { numeric: true }) : sort === "grader" ? (p.a.grader ?? "~").localeCompare(q.a.grader ?? "~") : q.score - p.score,
  );
  return (
    <>
      <PageHeader
        title={`Similarity · ${task.title}`}
        description={`High similarity — review. ${data.analysed} analysed submission${data.analysed === 1 ? "" : "s"}; pairs appear once both have been opened. The checker never changes a grade for it.`}
      />
      <TaskTabs taskId={taskId} active="similarity" />
      <form action={saveThresholdsAction} className="flex flex-wrap items-end gap-3 border-b border-rule px-5 py-3">
        <input type="hidden" name="taskId" value={taskId} />
        <div className="grid gap-1">
          <Label htmlFor="flag" className="text-xs">
            Flag at
          </Label>
          <Input id="flag" name="flag" type="number" step="0.05" min="0.05" max="1" defaultValue={data.thresholds.flag} className="h-8 w-24" />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="strong" className="text-xs">
            Strong at
          </Label>
          <Input id="strong" name="strong" type="number" step="0.05" min="0.05" max="1" defaultValue={data.thresholds.strong} className="h-8 w-24" />
        </div>
        <Button type="submit" size="sm" variant="outline" disabled={task.courseStatus === "archived"}>
          Save thresholds
        </Button>
        {typeof sp.error === "string" && (
          <p role="alert" className="text-[0.8125rem] text-danger">
            {sp.error}
          </p>
        )}
        <nav aria-label="Sort" className="ml-auto flex items-center gap-1 text-xs text-ink-2">
          <ArrowDownUp className="size-3.5" aria-hidden /> Sort:
          {(Object.keys(SORTS) as (keyof typeof SORTS)[]).map((k) => (
            <Link key={k} href={`/admin/similarity/${taskId}?sort=${k}`} aria-current={k === sort ? "true" : undefined} className="rounded px-1.5 py-0.5 hover:bg-sunken aria-[current]:bg-ink aria-[current]:text-bg">
              {SORTS[k]}
            </Link>
          ))}
        </nav>
      </form>
      {pairs.length === 0 ? (
        <EmptyState icon={ScanSearch} title="No pairs above the threshold">
          Nothing at or above {Math.round(data.thresholds.flag * 100)}% among the analysed submissions.
        </EmptyState>
      ) : (
        <div className="bg-surface">
          <Table aria-label="Similar pairs">
            <thead>
              <tr>
                <Th className="w-28">Score</Th>
                <Th>Student</Th>
                <Th>Similar to</Th>
                <Th>Shared files</Th>
              </tr>
            </thead>
            <tbody>
              {pairs.map((p) => (
                <Tr key={`${p.a.studentId}:${p.b.studentId}`} data-testid="similarity-pair">
                  <Td>
                    <StatusChip status={p.level === "strong" ? "fail" : "warn"} label={`${Math.round(p.score * 100)}%`} />
                  </Td>
                  <Td>
                    <Side s={p.a} taskId={taskId} />
                  </Td>
                  <Td>
                    <Side s={p.b} taskId={taskId} />
                  </Td>
                  <Td className="font-mono text-xs text-ink-2">{p.sharedFiles.join(", ") || "—"}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
    </>
  );
}
