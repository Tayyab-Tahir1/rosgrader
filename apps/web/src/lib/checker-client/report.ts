import { z } from "zod";
import type { MatchedRegion } from "./regions";

/**
 * The checker's report contract (`services/checker/report.schema.json`, schema_version "1"). Parsed leniently:
 * unknown fields are ignored (additive changes keep the version), missing optional arrays default to empty.
 */
const evidence = z.object({ path: z.string(), line: z.number().nullish(), excerpt: z.string().nullish() }).loose();

const check = z
  .object({
    id: z.string(),
    title: z.string().default(""),
    status: z.enum(["pass", "fail", "warn", "skip", "error"]),
    summary: z.string().default(""),
    evidence: z.array(evidence).default([]),
    details: z.record(z.string(), z.unknown()).nullish(),
  })
  .loose();

const rubricRow = z
  .object({
    item_title: z.string(),
    row: z.string().nullish(),
    row_key: z.string(),
    row_key_norm: z.string(),
    answer: z.string().nullish(),
    confidence: z.number().default(0),
    basis: z.enum(["auto", "needs_human"]),
    check_ids: z.array(z.string()).default([]),
    explanation: z.string().default(""),
  })
  .loose();

const range = z.tuple([z.number().int().min(1), z.number().int().min(1)]);
const region = z
  .object({ file: z.string(), lines: range, peer_file: z.string(), peer_lines: range, tokens: z.number().default(0) })
  .loose()
  .refine((r) => r.lines[0] <= r.lines[1] && r.peer_lines[0] <= r.peer_lines[1]);

/**
 * Matched line ranges arrived with checker 0.2.0: older reports have none, a malformed range is skipped. They stay in
 * the checker's own (snake_case) shape here — the parsed report is stored and parsed again — and become
 * `MatchedRegion`s in `similarityHits`.
 */
const regions = z
  .array(z.unknown())
  .default([])
  .transform((items) => items.flatMap((item) => {
    const r = region.safeParse(item);
    return r.success ? [r.data] : [];
  }));

const similarity = z.object({ peer_id: z.string(), score: z.number(), shared_files: z.array(z.string()).default([]), regions }).loose();

export const reportSchema = z
  .object({
    schema_version: z.string(),
    status: z.enum(["ok", "error"]),
    reason: z.string().default(""),
    task_id: z.string().default(""),
    submission: z
      .object({
        archive_name: z.string().nullish(),
        package_name: z.string().nullish(),
        detected_student_code: z.string().nullish(),
        tree: z.array(z.string()).default([]),
        flags: z.array(z.string()).default([]),
      })
      .loose()
      .nullish(),
    checks: z.array(check).default([]),
    rubric: z.array(rubricRow).default([]),
    build: z
      .object({ status: z.string(), reason: z.string().default(""), duration_s: z.number().default(0), log_tail: z.string().default("") })
      .loose()
      .nullish(),
    similarity: z.array(similarity).default([]),
    /** `student-<id>` → version of that peer's submission the analysis compared against (added by the web app). */
    peer_versions: z.record(z.string(), z.string()).default({}),
    summary_markdown: z.string().default(""),
    durations: z.record(z.string(), z.number()).nullish(),
  })
  .loose();

export type CheckerReport = z.infer<typeof reportSchema>;
export type ReportCheck = z.infer<typeof check>;
export type ReportRubricRow = z.infer<typeof rubricRow>;
export type ReportSimilarity = z.infer<typeof similarity>;

export function parseReport(value: unknown): CheckerReport | null {
  const r = reportSchema.safeParse(value);
  return r.success && r.data.schema_version === "1" ? r.data : null;
}

export interface CheckCounts {
  pass: number;
  fail: number;
  needsHuman: number;
}

/**
 * One count per rubric row: `needs_human` rows need the grader; `auto` rows pass unless one of their checks
 * failed (a warn never lands in an auto row with high confidence, per the checker's uncertainty rule).
 */
export function checkCounts(report: CheckerReport): CheckCounts {
  const status = new Map(report.checks.map((c) => [c.id, c.status]));
  const counts: CheckCounts = { pass: 0, fail: 0, needsHuman: 0 };
  for (const row of report.rubric) {
    if (row.basis === "needs_human" || row.answer == null) counts.needsHuman += 1;
    else if (row.check_ids.some((id) => status.get(id) === "fail")) counts.fail += 1;
    else counts.pass += 1;
  }
  return counts;
}

/**
 * Peer ids the web app sends to the checker are `student-<id>` (the peer submission's directory name), so a
 * similarity entry can be traced back to a student. Anything else (e.g. `_template`) maps to null.
 */
export function peerDirName(studentId: number): string {
  return `student-${studentId}`;
}

export function peerStudentId(peerId: string): number | null {
  const m = /^student-(\d+)$/.exec(peerId);
  return m ? Number(m[1]) : null;
}

export interface SimilarityHit {
  studentId: number;
  score: number;
  sharedFiles: string[];
  regions: MatchedRegion[];
  /** Version tag of the peer's submission at analysis time (null for runs recorded before this was kept). */
  peerVersion: string | null;
}

/** Similarity entries that point at a known student, strongest first. */
export function similarityHits(report: CheckerReport): SimilarityHit[] {
  const hits: SimilarityHit[] = [];
  for (const s of report.similarity) {
    const studentId = peerStudentId(s.peer_id);
    if (studentId !== null) hits.push({
        studentId,
        score: s.score,
        sharedFiles: s.shared_files,
        peerVersion: report.peer_versions[s.peer_id] ?? null,
        regions: s.regions.map((r): MatchedRegion => ({ file: r.file, lines: r.lines, peerFile: r.peer_file, peerLines: r.peer_lines, tokens: r.tokens })),
      });
  }
  return hits.sort((a, b) => b.score - a.score || a.studentId - b.studentId);
}

export type SimilarityLevel = "none" | "flag" | "strong";

/** Neutral wording everywhere ("high similarity — review"); thresholds are per task (default 0.5 / 0.8). */
export function similarityLevel(score: number, thresholds: { flag: number; strong: number }): SimilarityLevel {
  if (score >= thresholds.strong) return "strong";
  if (score >= thresholds.flag) return "flag";
  return "none";
}
