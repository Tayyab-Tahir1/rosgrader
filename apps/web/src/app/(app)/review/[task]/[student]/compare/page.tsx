import { eq } from "drizzle-orm";
import { ArrowLeft, Copy, Lock } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CompareView } from "@/components/similarity/CompareView";
import { MAX_COLUMNS_PEERS, strongestPeers } from "@/components/similarity/types";
import { EmptyState } from "@/components/shell/EmptyState";
import { Button } from "@/components/ui/button";
import { assertStudentAccess, loadTask } from "@/lib/allocation/access";
import { assertRotationConfirmedToView } from "@/lib/allocation/drops";
import { actorOf, requireUser } from "@/lib/auth/server";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import { bestFile } from "@/lib/checker-client/regions";
import { similarityHits } from "@/lib/checker-client/report";
import { getDb } from "@/lib/db/db";
import { students } from "@/lib/db/schema";
import { currentAnalysis } from "@/lib/grades/analysis";
import { stalePeerIds } from "@/lib/grades/similarity";
import { taskSettingsOf } from "@/lib/grades/settings";
import { notFoundOn, taskIdParam } from "../../../../_lib/context";
import { workspaceAnalysis } from "../../../../_lib/review-view";

export const metadata: Metadata = { title: "Compare copies" };

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/**
 * `/review/<task>/<student>/compare?peers=3,4&file=…&line=…` — the compare view as a full page. Same access as
 * the review workspace (whoever may open the student, rotation confirmed); the peers must be among this student's
 * flagged matches, which the file API checks again for every request.
 */
export default async function ComparePage({ params, searchParams }: PageProps<"/review/[task]/[student]/compare">) {
  const user = await requireUser();
  const p = await params;
  const taskId = taskIdParam(p.task);
  const studentId = taskIdParam(p.student);
  const sp = await searchParams;
  const db = getDb();
  let task;
  try {
    task = loadTask(db, taskId);
  } catch (error) {
    notFoundOn(error);
  }
  const back = (
    <Button asChild variant="outline" size="sm">
      <Link href={`/queue/${taskId}`}>Back to my queue</Link>
    </Button>
  );
  try {
    assertRotationConfirmedToView(db, assertStudentAccess(db, actorOf(user), taskId, studentId), taskId, studentId);
  } catch (error) {
    if (error instanceof AccessDeniedError) {
      return (
        <EmptyState icon={Lock} title="This student is not allocated to you" level={1} action={back}>
          Graders see only the students assigned to them. Ask an admin if you think this is wrong.
        </EmptyState>
      );
    }
    if (error instanceof DomainError && error.code === "rotation_unconfirmed") {
      return (
        <EmptyState icon={Lock} title="Open the student from your queue first" level={1} action={back}>
          You graded this student before, or they were assigned to you on an earlier task; confirm that when you open them, then come back to
          the comparison.
        </EmptyState>
      );
    }
    throw error;
  }
  const student = db.select().from(students).where(eq(students.id, studentId)).get();
  if (!student) notFound();

  const state = currentAnalysis(db, taskId, studentId);
  const stale = state.state === "done" ? stalePeerIds(db, taskId, similarityHits(state.report)) : undefined;
  const analysis = workspaceAnalysis(db, state, studentId, taskSettingsOf(db, taskId).similarity, null, stale);
  const candidates = analysis.similarity.filter((s) => s.level !== "none" && !s.stale);
  const requested = (first(sp.peers) ?? "")
    .split(",")
    .map((part) => Number(part))
    .filter((id) => candidates.some((c) => c.studentId === id));
  const peers = requested.length > 0 ? requested.slice(0, MAX_COLUMNS_PEERS) : strongestPeers(candidates).map((c) => c.studentId);
  const file = first(sp.file) || bestFile(candidates);
  const line = Number(first(sp.line));

  return (
    <div className="flex h-[calc(100dvh-var(--bar-h)-2.5rem-1px)] min-h-[36rem] flex-col overflow-hidden">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-rule bg-surface px-4 py-2.5">
        <Link href={`/review/${taskId}/${studentId}`} className="inline-flex items-center gap-1 text-[0.8125rem] text-ink-2 hover:text-ink">
          <ArrowLeft className="size-4" aria-hidden /> Back to the review
        </Link>
        <h1 className="flex items-center gap-2 text-base font-semibold">
          <Copy className="size-4 text-warn" aria-hidden /> Compare copies
        </h1>
        <span className="text-[0.8125rem]">{student.fullName}</span>
        <span className="font-mono text-xs text-ink-2">{student.code ?? "no code"}</span>
        <span className="text-xs text-ink-3">{task.title}</span>
      </div>
      {analysis.state !== "done" ? (
        <EmptyState icon={Copy} title="No analysis yet">
          Open the student in the review workspace first; the comparison uses the checker&apos;s result.
        </EmptyState>
      ) : analysis.similarity.some((c) => c.stale) && candidates.length === 0 ? (
        <EmptyState icon={Copy} title="Peer resubmitted — re-analyse to compare" level={2}>
          A student this one matched has uploaded a new version since the analysis. Open the student in the review workspace and use Re-analyse.
        </EmptyState>
      ) : candidates.length === 0 || !file ? (
        <EmptyState icon={Copy} title="No similar submissions">
          No other submission of this task matches this one at or above the task&apos;s threshold.
        </EmptyState>
      ) : (
        <div className="min-h-0 flex-1 bg-surface">
          <CompareView base={`/review/${taskId}/${studentId}`} candidates={candidates} initial={{ peers, file, line: Number.isFinite(line) && line > 0 ? line : null }} />
        </div>
      )}
    </div>
  );
}
