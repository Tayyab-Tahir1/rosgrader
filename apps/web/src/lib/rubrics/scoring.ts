import { type Answers, type AnswerValue, type Rubric, type Unit, unitsOf } from "./model";

export interface ScoreLine {
  key: string;
  answer: AnswerValue;
  points: number;
}

export interface Score {
  /** Sum of the points of every answer given. */
  points: number;
  /** Best achievable total (every unit at its highest option; multi-choice: all positive options). */
  max: number;
  /** Worst achievable total. */
  min: number;
  lines: ScoreLine[];
}

const round = (n: number) => Math.round(n * 1000) / 1000 || 0;

function selected(answer: AnswerValue | undefined): string[] {
  if (answer === undefined) return [];
  return Array.isArray(answer) ? answer : [answer];
}

function unitRange(unit: Unit): { max: number; min: number } {
  if (unit.options.length === 0) return { max: 0, min: 0 };
  const pts = unit.options.map((o) => o.points);
  if (unit.kind === "multi_choice") {
    return {
      max: pts.filter((p) => p > 0).reduce((s, p) => s + p, 0),
      min: pts.filter((p) => p < 0).reduce((s, p) => s + p, 0),
    };
  }
  return { max: Math.max(...pts), min: Math.min(...pts) };
}

/**
 * Pure score of a set of answers against a rubric: each chosen option adds its points (penalties are
 * negative points). Text answers and unknown labels score 0 — `validateAnswers` reports the latter.
 */
export function scoreRubric(rubric: Pick<Rubric, "sections">, answers: Answers): Score {
  let points = 0;
  let max = 0;
  let min = 0;
  const lines: ScoreLine[] = [];
  for (const unit of unitsOf(rubric)) {
    const range = unitRange(unit);
    max += range.max;
    min += range.min;
    const answer = answers[unit.key];
    if (answer === undefined || unit.options.length === 0) continue;
    const byLabel = new Map(unit.options.map((o) => [o.label, o.points]));
    const linePoints = selected(answer).reduce((s, label) => s + (byLabel.get(label) ?? 0), 0);
    points += linePoints;
    lines.push({ key: unit.key, answer, points: round(linePoints) });
  }
  return { points: round(points), max: round(max), min: round(min), lines };
}

export function isAnswered(unit: Pick<Unit, "kind">, answer: AnswerValue | undefined): boolean {
  if (answer === undefined) return false;
  if (Array.isArray(answer)) return answer.length > 0;
  return answer.trim() !== "";
}

export interface MissingAnswer {
  key: string;
  title: string;
  row: string | null;
  sectionId: string;
}

export interface InvalidAnswer {
  key: string;
  reason: "unknown_option" | "not_multiple" | "unknown_key";
}

export interface AnswerValidation {
  ok: boolean;
  missing: MissingAnswer[];
  invalid: InvalidAnswer[];
}

/** Which required units are unanswered, and which answers don't fit the rubric (the Submit gate). */
export function validateAnswers(rubric: Pick<Rubric, "sections">, answers: Answers): AnswerValidation {
  const units = unitsOf(rubric);
  const missing: MissingAnswer[] = [];
  const invalid: InvalidAnswer[] = [];
  const known = new Set(units.map((u) => u.key));
  for (const unit of units) {
    const answer = answers[unit.key];
    if (!isAnswered(unit, answer)) {
      if (unit.required) missing.push({ key: unit.key, title: unit.title, row: unit.row, sectionId: unit.sectionId });
      continue;
    }
    if (unit.options.length === 0) continue;
    if (Array.isArray(answer) && unit.kind !== "multi_choice") {
      invalid.push({ key: unit.key, reason: "not_multiple" });
      continue;
    }
    const labels = new Set(unit.options.map((o) => o.label));
    if (selected(answer).some((a) => !labels.has(a))) invalid.push({ key: unit.key, reason: "unknown_option" });
  }
  for (const key of Object.keys(answers)) {
    if (!known.has(key)) invalid.push({ key, reason: "unknown_key" });
  }
  return { ok: missing.length === 0 && invalid.length === 0, missing, invalid };
}
