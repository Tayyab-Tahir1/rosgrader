import type { CheckerReport, ReportCheck, ReportRubricRow } from "./report";

/**
 * Checker rubric rows → grading-sheet suggestions, matched on the checker's `row_key_norm` ↔ the rubric's
 * `keyNorm` (whitespace collapsed). Structurally identical to S8's `AutoAnswer` (lib/rubrics/sheet.ts).
 */
export interface AutoAnswer {
  answer?: string | string[];
  confidence?: number;
  basis?: "auto" | "needs_human";
  evidence?: string;
  hint?: string;
}

export interface SheetUnitRef {
  key: string;
  keyNorm: string;
  /** Option labels; a suggestion that is not one of them is dropped (only the hint stays). */
  options?: readonly string[];
  /** S51: an option's former label → its label now (wording fixed in place); the checker may still answer the former. */
  aliases?: Readonly<Record<string, string>>;
}

/** Same normalisation as the checker (`row_key_norm`) and S8 (`normKey`). */
export function normKey(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function evidenceLine(checks: ReportCheck[]): string | undefined {
  for (const c of checks) {
    const e = c.evidence[0];
    if (e) return `${c.summary || c.title}${e.path ? ` — ${e.path}${e.line ? `:${e.line}` : ""}` : ""}`;
  }
  const c = checks.find((x) => x.summary);
  return c ? c.summary : undefined;
}

/**
 * Suggestion for one rubric row: the answer only when it is a valid option (or an option's former label, given as the
 * option's label now); hints for rows needing a human.
 */
export function toAutoAnswer(row: ReportRubricRow, checks: ReportCheck[], options?: readonly string[], aliases?: Readonly<Record<string, string>>): AutoAnswer {
  const answer = row.answer != null && options?.length && !options.includes(row.answer) && aliases && Object.hasOwn(aliases, row.answer) ? aliases[row.answer] : row.answer;
  const valid = answer != null && (!options || options.length === 0 || options.includes(answer));
  const out: AutoAnswer = { confidence: row.confidence, basis: row.basis };
  if (valid) out.answer = answer;
  const evidence = evidenceLine(checks);
  if (evidence) out.evidence = evidence;
  if (row.basis === "needs_human") {
    const hint = row.explanation || (row.answer ? `The checker leans “${row.answer}” (${Math.round(row.confidence * 100)}%)` : "");
    if (hint) out.hint = hint;
  }
  return out;
}

export interface AutoMapping {
  byKey: Record<string, AutoAnswer>;
  /** Checker rows that matched no rubric unit (spec drift). */
  unmatched: string[];
}

export function autoAnswersFor(report: CheckerReport, units: readonly SheetUnitRef[]): AutoMapping {
  const unitByNorm = new Map(units.map((u) => [normKey(u.keyNorm || u.key), u]));
  const checkById = new Map(report.checks.map((c) => [c.id, c]));
  // A Map, then fromEntries: own data properties even for titles like "__proto__", and a plain serializable object.
  const found = new Map<string, AutoAnswer>();
  const unmatched: string[] = [];
  for (const row of report.rubric) {
    const unit = unitByNorm.get(normKey(row.row_key_norm || row.row_key));
    if (!unit) {
      unmatched.push(row.row_key);
      continue;
    }
    const checks = row.check_ids.map((id) => checkById.get(id)).filter((c): c is ReportCheck => c !== undefined);
    found.set(unit.key, toAutoAnswer(row, checks, unit.options, unit.aliases));
  }
  return { byKey: Object.fromEntries(found), unmatched };
}

/** What gets stored with a grade as "auto said": only rows the sheet pre-selected (usable suggestions). */
export function preselected(auto: Record<string, AutoAnswer>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, a] of Object.entries(auto)) {
    if (a.answer === undefined || Array.isArray(a.answer)) continue;
    if (a.basis === "needs_human" && (a.confidence ?? 0) < 0.5) continue;
    out[key] = a.answer;
  }
  return out;
}
