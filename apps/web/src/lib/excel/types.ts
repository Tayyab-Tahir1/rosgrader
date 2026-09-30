import { slugOfTaskLabel } from "@/lib/moodle/task-slug";

/** Header texts of a task sheet in the course's grading workbook (Estonian names kept as-is). */
export const TASK_COLUMNS = [
  "Eesnimi",
  "Perekonnanimi",
  "Package number",
  "HW submitted",
  "Grader",
  "Done",
  "Comments",
] as const;

export interface GradingRow {
  firstName: string;
  lastName: string;
  /** Raw "Package number" cell text (usually the 6-digit student code). */
  packageNumber: string;
  submitted: boolean | null;
  /** Grader's first name as written in the sheet. */
  grader: string;
  done: boolean | null;
  comments: string;
}

export interface TaskSheet {
  /** `task-1`, `task-3.1`, … — matches `tasks.slug`. */
  slug: string;
  sheetName: string;
  rows: GradingRow[];
}

export interface OverviewRow {
  firstName: string;
  lastName: string;
  packageNumber: string;
  /** slug → Yes/No/blank */
  tasks: Record<string, boolean | null>;
}

export interface GradingWorkbook {
  tasks: TaskSheet[];
  overview: OverviewRow[];
  warnings: string[];
}

/** `Task3.1` / `Task 3.1` / `task-3.1` → `task-3.1` (same rule as Moodle titles); null for other sheet names. */
export function slugOfSheetName(name: string): string | null {
  return slugOfTaskLabel(name);
}

/** `task-3.1` → `Task3.1` (the original workbook's naming); null for slugs that are not `task-<n>`. */
export function sheetNameOfSlug(slug: string): string | null {
  const m = /^task-(\d+(?:\.\d+)?)$/.exec(slug);
  return m ? `Task${m[1]}` : null;
}

export const OVERVIEW_SHEET = "Overview";
