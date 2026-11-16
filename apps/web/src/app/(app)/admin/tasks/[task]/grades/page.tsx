import { and, eq, inArray } from "drizzle-orm";
import { Gavel } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AdjustButton, OverrideButton, RecomputeButton, RemoveAdjustmentButton } from "@/components/grades/AdjustmentDialogs";
import { Table, Td, Th, Tr } from "@/components/data/DataTable";
import { SheetSyncState } from "@/components/grades/SheetSyncState";
import { PageHeader } from "@/components/shell/AppShell";
import { loadTask } from "@/lib/allocation/access";
import { requireAdmin } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { allocations, grades, rubricVersions, students, submissions, users } from "@/lib/db/schema";
import { getTaskRubricVersionId } from "@/lib/rubrics/repo";
import { loadScoreParts, loadScores, scoreKey } from "@/lib/grades/repo";
import { formatDelta, formatPoints } from "@/lib/grades/score";
import { taskSettingsOf } from "@/lib/grades/settings";
import { cn } from "@/lib/utils";
import { notFoundOn, taskIdParam } from "../../../../_lib/context";
import { retrySheetAction } from "../../../../review/[task]/[student]/actions";
import { getSafetyMode } from "@/lib/safety/mode";
import { reviewBucket } from "@/lib/review/state";
import { TaskTabs } from "../TaskTabs";
import { addAdjustmentAction, clearOverrideAction, recomputeAction, removeAdjustmentAction, setOverrideAction } from "./actions";

export const metadata: Metadata = { title: "Grades & points" };

export default async function TaskGradesPage({ params }: PageProps<"/admin/tasks/[task]/grades">) {
  await requireAdmin();
  const taskId = taskIdParam((await params).task);
  const db = getDb();
  let task;
  try {
    task = loadTask(db, taskId);
  } catch (error) {
    notFoundOn(error);
  }
  const readOnly = task.courseStatus === "archived";
  const settings = taskSettingsOf(db, taskId);
  const scores = loadScores(db, [taskId]);
  const parts = loadScoreParts(db, [taskId]);
  const subs = db.select({ s: submissions.studentId }).from(submissions).where(and(eq(submissions.taskId, taskId), inArray(submissions.status, ["submitted", "reopened"]))).all();
  const ids = [...new Set([...subs.map((s) => s.s), ...[...scores.keys()].map((k) => Number(k.split(":")[1]))])];
  const people = new Map(db.select({ id: students.id, name: students.fullName, code: students.code }).from(students).all().map((s) => [s.id, s]));
  const names = new Map(db.select({ id: users.id, name: users.fullName }).from(users).all().map((u) => [u.id, u.name]));
  const graderOf = new Map([
    ...db.select({ s: allocations.studentId, g: allocations.graderId }).from(allocations).where(eq(allocations.taskId, taskId)).all().map((a) => [a.s, a.g] as const),
    ...db.select({ s: grades.studentId, g: grades.graderId }).from(grades).where(and(eq(grades.taskId, taskId), eq(grades.isCurrent, true))).all().map((g) => [g.s, g.g] as const),
  ]);
  const current = new Map(
    db
      .select()
      .from(grades)
      .where(and(eq(grades.taskId, taskId), eq(grades.isCurrent, true)))
      .all()
      .map((g) => [g.studentId, g] as const),
  );
  const live = getSafetyMode(db).mode === "live";
  const toSheet = settings.appendToSheet && Boolean(task.responsesSheetId);
  const rows = ids
    .map((sid) => ({ sid, person: people.get(sid), score: scores.get(scoreKey(taskId, sid)) ?? null, split: parts.get(scoreKey(taskId, sid)) ?? null }))
    .sort((a, b) => (a.person?.name ?? "").localeCompare(b.person?.name ?? "", "en", { numeric: true }));
  const p = settings.latePenalty;
  const assigned = getTaskRubricVersionId(db, taskId);
  const sheetRow = assigned ? db.select({ rubricId: rubricVersions.rubricId, version: rubricVersions.version }).from(rubricVersions).where(eq(rubricVersions.id, assigned)).get() : undefined;

  return (
    <>
      <PageHeader
        title={`Grades & points · ${task.title}`}
        description={
          <>
            Final = override ?? rubric score + adjustments{settings.allowNegative ? "" : ", never below 0"}. Late penalty:{" "}
            {p.enabled ? `−${p.pointsPerDay} per started day${p.cap !== null ? `, cap ${p.cap}` : ""}${p.graceMinutes ? `, ${p.graceMinutes} min grace` : ""} (extensions respected)` : "off"}.
          </>
        }
        actions={
          !readOnly && (
            <RecomputeButton taskId={taskId} action={recomputeAction} />
          )
        }
      />
      <TaskTabs taskId={taskId} active="grades" />
      <p className="flex flex-wrap items-center gap-2 border-b border-rule px-5 py-2 text-xs text-ink-2" data-testid="assigned-sheet">
        {sheetRow ? (
          <>
            Graded with grading sheet v{sheetRow.version}.
            <Link href={`/admin/rubrics/${sheetRow.rubricId}/edit`} className="font-medium text-accent hover:underline">
              Open the sheet — change points and “Re-score existing grades” there
            </Link>
          </>
        ) : (
          <>
            No grading sheet assigned yet.
            <Link href="/admin/rubrics" className="font-medium text-accent hover:underline">
              Assign one under Grading sheets
            </Link>
          </>
        )}
      </p>
      <div className="bg-surface">
        <Table aria-label="Scores">
          <thead>
            <tr>
              <Th>Student</Th>
              <Th>Grader</Th>
              <Th className="text-right">Rubric</Th>
              <Th>Adjustments</Th>
              <Th>Override</Th>
              <Th className="text-right">Computed</Th>
              <Th className="text-right">Final</Th>
              {toSheet && <Th>Responses sheet</Th>}
              <Th>
                <span className="sr-only">Actions</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ sid, person, score, split }) => {
              const name = person?.name ?? `Student #${sid}`;
              const g = graderOf.get(sid);
              return (
                <Tr key={sid} data-testid="score-row" data-student={name}>
                  <Td className="font-medium whitespace-nowrap">
                    {current.has(sid) ? (
                      <Link href={`/review/${taskId}/${sid}?view=1`} className="hover:underline">
                        {name}
                      </Link>
                    ) : (
                      name
                    )}{" "}
                    <span className="font-mono text-xs font-normal text-ink-3">{person?.code}</span>
                    {current.get(sid)?.isTest && (
                      <span data-testid="test-grade-chip" className="ml-1.5 inline-flex h-[var(--chip-h)] items-center rounded-[var(--chip-radius)] border border-warn/40 bg-warn-bg px-1.5 text-xs font-normal text-warn">
                        Test grade
                      </span>
                    )}
                  </Td>
                  <Td className="text-ink-2">{g ? names.get(g) : "—"}</Td>
                  <Td className="text-right font-mono">
                    {formatPoints(score?.rubricScore)}
                    {split && (
                      <span className="block text-xs font-normal whitespace-nowrap text-ink-3" data-testid="rubric-parts" title="Compulsory part + bonus part">
                        {formatPoints(split.compulsory.points)} + <span className="text-bonus">{formatPoints(split.bonus.points)} bonus</span>
                      </span>
                    )}
                  </Td>
                  <Td>
                    <span className="flex flex-wrap gap-1">
                      {score?.adjustments.map((a) => (
                        <span
                          key={a.id}
                          title={a.reason}
                          data-testid="adjustment-chip"
                          className={cn(
                            "inline-flex h-[var(--chip-h)] items-center gap-1 rounded-[var(--chip-radius)] border border-current/20 px-1.5 text-xs",
                            a.points < 0 ? "bg-fail-bg text-fail" : "bg-pass-bg text-pass",
                          )}
                        >
                          <span className="font-mono">{formatDelta(a.points)}</span>
                          <span className="max-w-40 truncate text-ink-2">{a.kind === "late_penalty" ? "late (auto)" : a.reason}</span>
                          {a.kind === "manual" && !readOnly && <RemoveAdjustmentButton taskId={taskId} adjustmentId={a.id} label={a.reason} action={removeAdjustmentAction} />}
                        </span>
                      ))}
                    </span>
                  </Td>
                  <Td className="text-xs">
                    {score?.override ? (
                      <span className="inline-flex items-center gap-1 text-accent" title={score.override.reason}>
                        <Gavel className="size-3.5" aria-hidden /> {formatPoints(score.override.value)} · <span className="max-w-40 truncate text-ink-2">{score.override.reason}</span>
                      </span>
                    ) : (
                      <span className="text-ink-3">—</span>
                    )}
                  </Td>
                  <Td className={cn("text-right font-mono", score?.overridden && "text-ink-3 line-through")}>{formatPoints(score?.computed)}</Td>
                  <Td className="text-right font-mono font-semibold" data-testid="final-score">
                    {formatPoints(score?.final)}
                  </Td>
                  {toSheet && (
                    <Td className="text-xs" data-testid="sheet-state">
                      {(() => {
                        const g = current.get(sid);
                        if (!g || g.sheetStatus === "none") return <span className="text-ink-3">—</span>;
                        return <SheetSyncState live={live} approved={reviewBucket(g, score) === "approved"} grade={g} action={readOnly ? undefined : retrySheetAction.bind(null, taskId, sid, g.id)} />;
                      })()}
                    </Td>
                  )}
                  <Td>
                    {!readOnly && (
                      <span className="flex justify-end gap-0.5">
                        <AdjustButton taskId={taskId} studentId={sid} name={name} action={addAdjustmentAction} />
                        <OverrideButton
                          taskId={taskId}
                          studentId={sid}
                          name={name}
                          current={score?.override ? { value: score.override.value, reason: score.override.reason } : null}
                          setAction={setOverrideAction}
                          clearAction={clearOverrideAction}
                        />
                      </span>
                    )}
                  </Td>
                </Tr>
              );
            })}
          </tbody>
        </Table>
        {rows.length === 0 && <p className="px-5 py-6 text-[0.8125rem] text-ink-2">No submissions yet.</p>}
      </div>
    </>
  );
}

