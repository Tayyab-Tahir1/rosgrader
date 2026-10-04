import type { ApplyResult, ImportPlan } from "./plan";

/** What the Import/Export page shows for a dry run or an apply (JSON from `/admin/import-export/xlsx`). */
export interface ImportSummary {
  mode: "dry-run" | "apply";
  /** Dry run only: what Apply must send back (see importFingerprint). */
  fingerprint?: string;
  applied?: ApplyResult["applied"];
  matchedStudents: number;
  unmatched: ImportPlan["unmatchedStudents"];
  /** Matched by name only tolerantly (order, middle names, accents): the admin checks them. */
  tolerant: { sheet: string; row: number; name: string; student: string }[];
  unknownTaskSheets: string[];
  graders: ImportPlan["graderMatches"];
  codes: { student: string; from: string | null; to: string | null; conflict: string | null }[];
  allocations: { task: string; student: string; action: string; from: string | null; to: string }[];
  marks: { task: string; student: string; action: string; done: boolean; comments: string | null; hwSubmitted: boolean | null; overviewDone: boolean | null }[];
  /** Graders without an account whose rows are kept for them ("Kept for Dimitris until they join (…)"). */
  pending: ImportPlan["pendingGraders"];
  /** Destructive: workbook-history rows a real user now replaces, per name ("4 … kept for Dimitris will be replaced by …"). */
  retired: string[];
  /** Destructive: codes taken from a classmate who held them only through a package name. */
  reclaims: string[];
  overviewMismatches: ImportPlan["overviewMismatches"];
  warnings: string[];
}

const rows = (n: number) => `${n} workbook-history ${n === 1 ? "row" : "rows"}`;

export function summarise(plan: ImportPlan, mode: ImportSummary["mode"], applied?: ApplyResult["applied"]): ImportSummary {
  return {
    mode,
    ...(applied ? { applied } : {}),
    matchedStudents: plan.matchedStudents,
    unmatched: plan.unmatchedStudents,
    tolerant: plan.tolerantMatches.map((t) => ({ sheet: t.sheet, row: t.row, name: t.name, student: t.student })),
    unknownTaskSheets: plan.unknownTaskSheets,
    graders: plan.graderMatches,
    codes: plan.codeChanges.map((c) => ({ student: c.student.name, from: c.from, to: c.to, conflict: c.conflict })),
    allocations: plan.allocationChanges.filter((a) => a.action !== "unchanged").map((a) => ({ task: a.task, student: a.student.name, action: a.action, from: a.from, to: a.to })),
    marks: plan.markChanges
      .filter((m) => m.action !== "unchanged")
      .map((m) => ({ task: m.task, student: m.student.name, action: m.action, done: m.done, comments: m.comments, hwSubmitted: m.hwSubmitted, overviewDone: m.overviewDone })),
    pending: plan.pendingGraders,
    retired: plan.retirements.map((r) => `${rows(r.rows)} kept for ${r.excelName} will be replaced by ${r.userName}`),
    reclaims: plan.codeReclaims.map((r) => `${r.code}: package holder ${r.holder}${r.outsideCourse ? " (not in this course)" : ""} loses it to ${r.to}`),
    overviewMismatches: plan.overviewMismatches,
    warnings: plan.warnings,
  };
}
