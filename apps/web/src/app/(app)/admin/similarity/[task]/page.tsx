import { ArrowDownUp, GitCompareArrows, ScanSearch } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Table, Td, Th, Tr } from "@/components/data/DataTable";
import { PageHeader } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { CopyGroupChip } from "@/components/similarity/CopyChip";
import { StatusChip } from "@/components/status/StatusChip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { loadTask } from "@/lib/allocation/access";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { type SimilarityGroup, type SimilaritySide, similarityPairs } from "@/lib/grades/similarity";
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

const VIEWS = { pairs: "Pairs", groups: "Groups" } as const;

function compareHref(taskId: number, group: SimilarityGroup): string | null {
  const { anchor } = group;
  if (!anchor.file || anchor.peers.length === 0) return null;
  return `/review/${taskId}/${anchor.studentId}/compare?peers=${anchor.peers.join(",")}&file=${encodeURIComponent(anchor.file)}`;
}

function Groups({ groups, taskId }: { groups: SimilarityGroup[]; taskId: number }) {
  if (groups.length === 0) {
    return (
      <EmptyState icon={ScanSearch} title="No copy groups">
        No students are linked by matches at or above the flag threshold.
      </EmptyState>
    );
  }
  return (
    <div className="bg-surface">
      <Table aria-label="Copy groups">
        <thead>
          <tr>
            <Th className="w-40">Group</Th>
            <Th className="w-28">Top score</Th>
            <Th>Students</Th>
            <Th>Shared files</Th>
            <Th className="w-44">Review</Th>
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => {
            const href = compareHref(taskId, g);
            return (
              <Tr key={g.id} data-testid="copy-group">
                <Td>
                  <CopyGroupChip size={g.members.length} members={g.members.map((m) => m.name)} strong={g.level === "strong"} />
                </Td>
                <Td>
                  <StatusChip status={g.level === "strong" ? "fail" : "warn"} label={`${Math.round(g.maxScore * 100)}%`} />
                </Td>
                <Td>
                  <ul className="grid gap-1">
                    {g.members.map((m) => (
                      <li key={m.studentId}>
                        <Side s={m} taskId={taskId} />
                      </li>
                    ))}
                  </ul>
                </Td>
                <Td className="font-mono text-xs text-ink-2">{g.sharedFiles.join(", ") || "—"}</Td>
                <Td>
                  {href ? (
                    <Button asChild size="sm" variant="outline">
                      <Link href={href} data-testid="group-compare-all">
                        <GitCompareArrows aria-hidden /> Compare all
                      </Link>
                    </Button>
                  ) : (
                    <span className="text-xs text-ink-3">no shared file</span>
                  )}
                </Td>
              </Tr>
            );
          })}
        </tbody>
      </Table>
    </div>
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
  const view = (Object.keys(VIEWS) as (keyof typeof VIEWS)[]).find((k) => k === sp.view) ?? "pairs";
  const sizeOf = new Map(data.groups.flatMap((g) => g.members.map((m) => [m.studentId, g] as const)));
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
      <nav aria-label="View" className="flex items-center gap-1 border-b border-rule px-5 py-2 text-[0.8125rem]">
        {(Object.keys(VIEWS) as (keyof typeof VIEWS)[]).map((k) => (
          <Link
            key={k}
            href={`/admin/similarity/${taskId}${k === "pairs" ? "" : `?view=${k}`}`}
            aria-current={k === view ? "page" : undefined}
            className="rounded px-2 py-1 text-ink-2 hover:bg-sunken aria-[current]:bg-ink aria-[current]:text-bg"
          >
            {VIEWS[k]}
            <span className="ml-1.5 font-mono text-xs opacity-70">{k === "pairs" ? data.pairs.length : data.groups.length}</span>
          </Link>
        ))}
      </nav>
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
      {view === "groups" ? (
        <Groups groups={data.groups} taskId={taskId} />
      ) : pairs.length === 0 ? (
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
                    {(sizeOf.get(p.a.studentId)?.members.length ?? 0) >= 3 && (
                      <CopyGroupChip
                        className="mt-1"
                        size={sizeOf.get(p.a.studentId)!.members.length}
                        members={sizeOf.get(p.a.studentId)!.members.filter((m) => m.studentId !== p.a.studentId).map((m) => m.name)}
                        strong={sizeOf.get(p.a.studentId)!.level === "strong"}
                      />
                    )}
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
