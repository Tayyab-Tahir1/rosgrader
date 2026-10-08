import type { Unit } from "@/lib/rubrics/model";
import { type AutoAnswers, usableAuto } from "@/lib/rubrics/sheet";

/**
 * Rows per provider request, and requests per run: a run asks about at most `ROWS_PER_REQUEST × MAX_REQUESTS` rows.
 * S41: one request per run, so the files and the reference go out once (free plans count tokens per minute).
 */
export const ROWS_PER_REQUEST = 30;
export const MAX_REQUESTS = 1;

export interface RowToAsk {
  unit: Unit;
  /** The checker's own single answer (one of the row's options) and its confidence, when it gave one. */
  checker?: { option: string; confidence: number | null };
}

/**
 * S40: the rows an AI run asks about, in order — those that need the grader, then the checker's single-choice answers,
 * least confident first — capped at `ROWS_PER_REQUEST × MAX_REQUESTS`. App-filled code rows and text rows are never
 * asked; a multi-choice checker answer (or one that isn't one of the row's options) stays the checker's. Shared by the
 * server (what is sent) and the sheet (which rows show "AI checking…"), so both always agree. Client-safe and pure.
 */
export function rowsToAsk(units: readonly Unit[], auto: AutoAnswers): { rows: RowToAsk[]; leftOut: number } {
  const needs: RowToAsk[] = [];
  const checked: RowToAsk[] = [];
  for (const unit of units) {
    if (unit.options.length === 0 || unit.role === "grader_code" || unit.role === "student_code") continue;
    const a = Object.hasOwn(auto, unit.key) ? auto[unit.key] : undefined;
    if (!usableAuto(a)) {
      needs.push({ unit });
      continue;
    }
    const answer = a.answer;
    if (unit.kind === "multi_choice" || typeof answer !== "string" || !unit.options.some((o) => o.label === answer)) continue;
    checked.push({ unit, checker: { option: answer, confidence: a.confidence ?? null } });
  }
  checked.sort((x, y) => (x.checker?.confidence ?? 0) - (y.checker?.confidence ?? 0));
  const all = [...needs, ...checked];
  const rows = all.slice(0, ROWS_PER_REQUEST * MAX_REQUESTS);
  return { rows, leftOut: all.length - rows.length };
}
