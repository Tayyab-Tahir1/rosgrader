import "server-only";
import { inArray } from "drizzle-orm";
import { entryFor, type WsAnalysis, type WsEntry } from "@/components/workspace/types";
import { similarityHits, similarityLevel } from "@/lib/checker-client/report";
import type { Db } from "@/lib/db/db";
import { students } from "@/lib/db/schema";
import type { Actor } from "@/lib/auth/types";
import { listReview } from "@/lib/review/review";
import { type AnalysisState, NO_SPEC_MESSAGE } from "@/lib/grades/analysis";
import type { TreeEntry } from "@/lib/grades/submission-view";

/**
 * Report → serializable workspace model: names for the flagged similarity peers only (the student never matches
 * themself; peers below the task's flag threshold are counted, not sent).
 */
export function workspaceAnalysis(db: Pick<Db, "select">, state: AnalysisState, studentId: number, thresholds: { flag: number; strong: number }, finishedAt: Date | null, stale: Set<number> = new Set()): WsAnalysis {
  if (state.state !== "done") {
    return {
      state: state.state === "failed" && state.runId === null ? "not_run" : state.state,
      message: state.state === "failed" ? state.message : state.state === "no_spec" ? NO_SPEC_MESSAGE : undefined,
      checks: [],
      build: null,
      similarity: [],
      similarityBelow: 0,
      flags: [],
      packageName: null,
      detectedCode: null,
      finishedAt: null,
    };
  }
  const r = state.report;
  // Below the task's flag threshold a peer is nobody's business: only the count leaves the server.
  const others = similarityHits(r).filter((h) => h.studentId !== studentId);
  const hits = others.filter((h) => similarityLevel(h.score, thresholds) !== "none");
  const people = new Map(
    hits.length
      ? db
          .select({ id: students.id, name: students.fullName, code: students.code })
          .from(students)
          .where(
            inArray(
              students.id,
              hits.map((h) => h.studentId),
            ),
          )
          .all()
          .map((s) => [s.id, s])
      : [],
  );
  return {
    state: r.status === "error" ? "failed" : "done",
    message: r.status === "error" ? `The checker could not analyse this submission (${r.reason || "error"})` : undefined,
    checks: r.checks.map((c) => ({
      id: c.id,
      title: c.title || c.id,
      status: c.status,
      summary: c.summary,
      optional: c.details?.optional === true,
      evidence: c.evidence.map((e) => ({ path: e.path, line: e.line ?? null, excerpt: e.excerpt ?? null })),
    })),
    build: r.build ? { status: r.build.status, reason: r.build.reason, log: r.build.log_tail, seconds: r.build.duration_s } : null,
    similarity: hits.map((h) => ({
      studentId: h.studentId,
      name: people.get(h.studentId)?.name ?? `Student #${h.studentId}`,
      code: people.get(h.studentId)?.code ?? null,
      score: h.score,
      level: similarityLevel(h.score, thresholds),
      sharedFiles: h.sharedFiles,
      regions: h.regions,
      stale: stale.has(h.studentId),
    })),
    similarityBelow: others.length - hits.length,
    flags: r.submission?.flags ?? [],
    packageName: r.submission?.package_name ?? null,
    detectedCode: r.submission?.detected_student_code ?? null,
    finishedAt: finishedAt?.toISOString() ?? null,
  };
}

/**
 * The review header's code: a code from Moodle / Excel / an admin as it is, one that only the package names (saved
 * with source `package`, or detected by the checker but not saved because of a conflict) as "Code from package: …".
 */
export function codeLabel(student: { code: string | null; codeSource: string | null }, detected: string | null): string {
  if (student.code && student.codeSource !== "package") return student.code;
  const fromPackage = student.code ?? detected;
  return fromPackage ? `Code from package: ${fromPackage}` : "no code";
}

/** Tree entries with fail / warn dots where checks point. */
export function flaggedEntries(tree: TreeEntry[], analysis: WsAnalysis): WsEntry[] {
  const entries: WsEntry[] = tree.map((t) => ({ path: t.path, size: t.size, kind: t.kind }));
  for (const c of analysis.checks) {
    if (c.status !== "fail" && c.status !== "warn") continue;
    for (const e of c.evidence) {
      const hit = entryFor(entries, e.path);
      if (hit && hit.flag !== "fail") hit.flag = c.status === "fail" ? "fail" : "warn";
    }
  }
  return entries;
}

/** The grade after `gradeId` in the review list the reviewer came from (same tab, task and grader filters), else null. */
export function nextReviewHref(db: Db, actor: Actor, courseId: number, gradeId: number, from: { tab: string; taskId?: number; graderId?: number }): string | null {
  const bucket = (["to_review", "returned", "approved", "changed"] as const).find((b) => b === from.tab);
  const rows = listReview(db, actor, courseId, { taskId: from.taskId, graderId: from.graderId }).rows.filter((r) => (bucket ? r.bucket === bucket : r.bucket === "to_review" || r.bucket === "changed"));
  const at = rows.findIndex((r) => r.gradeId === gradeId);
  // after the grade that was just acted on, the list moves up: the "next" one is whatever now sits at its place
  const next = at >= 0 ? rows[at + 1] : rows[0];
  if (!next) return null;
  const qs = new URLSearchParams({ review: "1", ...(from.tab ? { tab: from.tab } : {}), ...(from.taskId ? { task: String(from.taskId) } : {}), ...(from.graderId ? { grader: String(from.graderId) } : {}) });
  return `/review/${next.taskId}/${next.studentId}?${qs}`;
}
