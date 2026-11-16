import { type AnswerValue, own, type Rubric, type Unit, unitsOf } from "./model";
import { roundPoints } from "./points";

export interface ScoreLine {
  key: string;
  answer: AnswerValue;
  /** Unrounded; only totals are rounded. */
  points: number;
}

export interface Score {
  /** Sum of the points of every answer given (rounded with `roundPoints`). */
  points: number;
  /** Best achievable total (every unit at its highest option; multi-choice: all positive options). */
  max: number;
  /** Worst achievable total. */
  min: number;
  lines: ScoreLine[];
}

/** Answers arriving from a client are untrusted: anything may sit under a key. */
export type UntrustedAnswers = Readonly<Record<string, unknown>>;

function isAnswerValue(v: unknown): v is AnswerValue {
  return typeof v === "string" || (Array.isArray(v) && v.every((x) => typeof x === "string"));
}

/** The distinct labels an answer selects (a hostile shape selects nothing). */
function selected(answer: unknown): string[] {
  if (typeof answer === "string") return [answer];
  if (Array.isArray(answer)) return [...new Set(answer.filter((x): x is string => typeof x === "string"))];
  return [];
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
 * Pure score of a set of answers against a rubric: each chosen option adds its points once (penalties are
 * negative points). Blank or unanswered rows, text answers, unknown labels and malformed values score 0 —
 * `validateAnswers` reports the last two.
 */
export function scoreRubric(rubric: Pick<Rubric, "sections">, answers: UntrustedAnswers): Score {
  let points = 0;
  let max = 0;
  let min = 0;
  const lines: ScoreLine[] = [];
  for (const unit of unitsOf(rubric)) {
    const range = unitRange(unit);
    max += range.max;
    min += range.min;
    const answer = own(answers, unit.key);
    if (!isAnswerValue(answer) || unit.options.length === 0) continue;
    const byLabel = new Map(unit.options.map((o) => [o.label, o.points]));
    const linePoints = selected(answer).reduce((s, label) => s + (byLabel.get(label) ?? 0), 0);
    points += linePoints;
    lines.push({ key: unit.key, answer, points: linePoints });
  }
  return { points: roundPoints(points), max: roundPoints(max), min: roundPoints(min), lines };
}

/** S53: a part of the sheet is a bonus when its section, question, grid or row title says so ("[Bonus] …", "Bonus task 1: …"). */
export const isBonusText = (text: string | null | undefined): boolean => /\bbonus\b/i.test(text ?? "");

/** The keys of the units that are bonus parts (see `isBonusText`). */
export function bonusKeys(rubric: Pick<Rubric, "sections">): Set<string> {
  const bonusSections = new Set(rubric.sections.filter((s) => isBonusText(s.title)).map((s) => s.id));
  return new Set(unitsOf(rubric).filter((u) => bonusSections.has(u.sectionId) || isBonusText(u.title) || isBonusText(u.row)).map((u) => u.key));
}

export interface ScorePart {
  points: number;
  max: number;
}

/** S53: what the compulsory and the bonus parts of the sheet scored, each against its own best total. */
export interface ScoreParts {
  compulsory: ScorePart;
  bonus: ScorePart;
}

/** The sheet's score split into its compulsory and bonus parts; null when the sheet has no bonus part with points. */
export function scoreParts(rubric: Pick<Rubric, "sections">, answers: UntrustedAnswers): ScoreParts | null {
  const bonus = bonusKeys(rubric);
  const units = unitsOf(rubric);
  const bonusMax = units.filter((u) => bonus.has(u.key)).reduce((s, u) => s + unitRange(u).max, 0);
  if (bonus.size === 0 || bonusMax <= 0) return null;
  const score = scoreRubric(rubric, answers);
  const sum = (inBonus: boolean) => score.lines.filter((l) => bonus.has(l.key) === inBonus).reduce((s, l) => s + l.points, 0);
  const compulsoryMax = units.filter((u) => !bonus.has(u.key)).reduce((s, u) => s + unitRange(u).max, 0);
  return {
    compulsory: { points: roundPoints(sum(false)), max: roundPoints(compulsoryMax) },
    bonus: { points: roundPoints(sum(true)), max: roundPoints(bonusMax) },
  };
}

export function isAnswered(unit: Pick<Unit, "kind">, answer: unknown): boolean {
  if (typeof answer === "string") return answer.trim() !== "";
  if (Array.isArray(answer)) return answer.length > 0;
  return false;
}

export interface MissingAnswer {
  key: string;
  title: string;
  row: string | null;
  sectionId: string;
}

export interface InvalidAnswer {
  key: string;
  reason: "unknown_option" | "not_multiple" | "unknown_key" | "duplicate_option" | "bad_shape";
}

export interface AnswerValidation {
  ok: boolean;
  missing: MissingAnswer[];
  invalid: InvalidAnswer[];
}

/**
 * Which required units are unanswered, and which answers don't fit the rubric: unknown keys, labels that are
 * not the unit's options, duplicates, arrays where one answer is expected, and anything that is not a string
 * or an array of strings. The Submit gate — and S4 re-runs it on the server for every posted grade.
 */
export function validateAnswers(rubric: Pick<Rubric, "sections">, answers: UntrustedAnswers): AnswerValidation {
  const units = unitsOf(rubric);
  const missing: MissingAnswer[] = [];
  const invalid: InvalidAnswer[] = [];
  const known = new Set(units.map((u) => u.key));
  for (const unit of units) {
    const answer = own(answers, unit.key);
    if (answer !== undefined && !isAnswerValue(answer)) {
      invalid.push({ key: unit.key, reason: "bad_shape" });
      continue;
    }
    if (!isAnswered(unit, answer)) {
      if (unit.required) missing.push({ key: unit.key, title: unit.title, row: unit.row, sectionId: unit.sectionId });
      continue;
    }
    if (Array.isArray(answer) && unit.kind !== "multi_choice") {
      invalid.push({ key: unit.key, reason: unit.options.length === 0 ? "bad_shape" : "not_multiple" });
      continue;
    }
    if (unit.options.length === 0) continue;
    // S44: the Student item holds the student's code from the system (or the grader's correction), which the form's
    // list may lack: one of its options, or six digits
    if (unit.role === "student_code" && typeof answer === "string") {
      const code = answer.trim();
      if (!unit.options.some((o) => o.label.trim() === code) && !/^\d{6}$/.test(code)) invalid.push({ key: unit.key, reason: "unknown_option" });
      continue;
    }
    const picked = Array.isArray(answer) ? answer : [answer as string];
    if (new Set(picked).size !== picked.length) {
      invalid.push({ key: unit.key, reason: "duplicate_option" });
      continue;
    }
    const labels = new Set(unit.options.map((o) => o.label));
    if (picked.some((a) => !labels.has(a))) invalid.push({ key: unit.key, reason: "unknown_option" });
  }
  for (const key of Object.keys(answers)) {
    if (!known.has(key)) invalid.push({ key, reason: "unknown_key" });
  }
  return { ok: missing.length === 0 && invalid.length === 0, missing, invalid };
}
