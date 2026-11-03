import { and, count, eq, inArray } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { assertAdmin } from "@/lib/auth/authorize";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { gradeDrafts, grades, rubrics, rubricVersions, taskRubric } from "@/lib/db/schema";
import { assertTaskWritable } from "@/lib/moodle/course-guard";
import { hasErrors, lintRubric } from "./lint";
import { type AnswerValue, type Item, type Rubric, rubricSchema, setOwn } from "./model";
import { contentHash } from "./repo";
import { RubricInvalidError } from "./versioning";

/**
 * "Fix wording" (S51): correct typos in a published or frozen sheet version in place, without starting a new version —
 * so grades already given stay on it and nothing needs a re-score. Only text changes: titles, descriptions, option,
 * column and row labels. Points, options, questions, `required`, roles and media stay exactly as they are, and so do
 * the answer keys (they match the responses-sheet header and the checker's rows). An option whose label changes keeps
 * the old one in `formerLabels`, and every stored answer that used it (grades, history copies, drafts) is relabelled.
 */

export interface TextChange {
  /** Where the text is, for people: "Section 2 › Wheel spacing › option 3". */
  where: string;
  before: string;
  after: string;
}

export interface TextFixPlan {
  /** The version's content with the new wording (keys untouched). */
  content: Rubric;
  changes: TextChange[];
  /** Answer key → (old option label → new label), for the units whose options were relabelled. */
  relabels: Map<string, Map<string, string>>;
}

export class TextFixError extends DomainError {
  constructor(message: string) {
    super("text_fix_structure", message);
    this.name = "TextFixError";
  }
}

const STRUCTURE = "Only the wording can change here — use “Edit (new version)” to change points, options, questions or required.";

function same(a: unknown, b: unknown, what: string): void {
  if (JSON.stringify(a ?? null) !== JSON.stringify(b ?? null)) throw new TextFixError(`${STRUCTURE} (${what})`);
}

const short = (s: string) => (s.length > 40 ? `${s.slice(0, 39)}…` : s) || "untitled";

/** The former labels after `before` became `after`: the old one remembered, the current one never listed. */
function formerAfter(list: string[] | undefined, before: string, after: string): string[] | undefined {
  if (before === after) return list;
  const out = [...new Set([...(list ?? []), before])].filter((l) => l !== after).slice(-20);
  return out.length > 0 ? out : undefined;
}

interface Walk {
  changes: TextChange[];
  relabels: Map<string, Map<string, string>>;
}

function text(w: Walk, where: string, before: string | undefined, after: string | undefined): string | undefined {
  const a = after ?? "";
  if ((before ?? "") !== a) w.changes.push({ where, before: before ?? "", after: a });
  return before === undefined && a === "" ? undefined : a;
}

function relabel(w: Walk, keys: string[], before: string, after: string): void {
  if (before === after) return;
  for (const key of keys) {
    const map = w.relabels.get(key) ?? new Map<string, string>();
    map.set(before, after);
    w.relabels.set(key, map);
  }
}

function fixItem(w: Walk, at: string, cur: Item, edit: Item): Item {
  same([cur.id, cur.type], [edit.id, edit.type], "a question was added, removed, moved or changed type");
  const where = `${at} › ${short(cur.title)}`;
  const words = { title: text(w, `${where} › title`, cur.title, edit.title) ?? "", description: text(w, `${where} › description`, cur.description, edit.description) };
  if (cur.type === "grid" && edit.type === "grid") {
    same(cur.columns.map((c) => c.id), edit.columns.map((c) => c.id), "grid columns");
    same(cur.rows.map((r) => [r.id, r.required, r.points]), edit.rows.map((r) => [r.id, r.required, r.points]), "grid rows or their points");
    const columns = cur.columns.map((c, i) => {
      const label = text(w, `${where} › column ${i + 1}`, c.label, edit.columns[i].label) ?? "";
      relabel(w, cur.rows.map((r) => r.key), c.label, label);
      const formerLabels = formerAfter(c.formerLabels, c.label, label);
      return { ...c, label, ...(formerLabels ? { formerLabels } : {}) };
    });
    if (new Set(columns.map((c) => c.label.trim())).size !== columns.length) throw new TextFixError(`“${short(words.title)}” would have two columns with the same label.`);
    const rows = cur.rows.map((r, i) => ({ ...r, label: text(w, `${where} › row ${i + 1}`, r.label, edit.rows[i].label) ?? "" }));
    return { ...cur, ...words, columns, rows };
  }
  if ((cur.type === "single_choice" || cur.type === "multi_choice" || cur.type === "dropdown") && edit.type === cur.type) {
    same([cur.required, cur.role, cur.options.map((o) => [o.id, o.points])], [edit.required, edit.role, edit.options.map((o) => [o.id, o.points])], "options, their points or required");
    const labels = edit.options.map((o) => o.label.trim());
    if (new Set(labels).size !== labels.length) throw new TextFixError(`“${short(words.title)}” would have two options with the same label.`);
    const options = cur.options.map((o, i) => {
      const label = edit.options[i].label;
      if (cur.role && label !== o.label) throw new TextFixError(`“${short(cur.title)}” lists grader or student codes — fix it with “Edit (new version)”.`);
      const fixed = text(w, `${where} › option ${i + 1}`, o.label, label) ?? "";
      relabel(w, [cur.key], o.label, fixed);
      const formerLabels = formerAfter(o.formerLabels, o.label, fixed);
      return { ...o, label: fixed, ...(formerLabels ? { formerLabels } : {}) };
    });
    return { ...cur, ...words, options };
  }
  if ((cur.type === "short_text" || cur.type === "long_text") && edit.type === cur.type) {
    same([cur.required, cur.role], [edit.required, edit.role], "required");
    return { ...cur, ...words };
  }
  return { ...cur, ...words };
}

/** Pure: what "Fix wording" would store for `edited` over `current`; refuses anything that isn't wording. */
export function planTextFix(current: Rubric, edited: Rubric): TextFixPlan {
  const w: Walk = { changes: [], relabels: new Map() };
  same(current.sections.map((s) => s.id), edited.sections.map((s) => s.id), "a section was added, removed or moved");
  const sections = current.sections.map((s, si) => {
    const e = edited.sections[si];
    const at = `Section ${si + 1}`;
    same(s.items.map((i) => i.id), e.items.map((i) => i.id), `${at}: a question was added, removed or moved`);
    return {
      ...s,
      title: text(w, `${at} › title`, s.title, e.title) ?? "",
      description: text(w, `${at} › description`, s.description, e.description),
      items: s.items.map((item, ii) => fixItem(w, at, item, e.items[ii])),
    };
  });
  const content: Rubric = {
    ...current,
    title: text(w, "Sheet title", current.title, edited.title) ?? "",
    description: text(w, "Sheet description", current.description, edited.description) ?? "",
    sections,
  };
  return { content, changes: w.changes, relabels: w.relabels };
}

/** Answers with every relabelled option replaced (own properties only, so a key like "__proto__" stays data). */
export function relabelAnswers<T extends Readonly<Record<string, unknown>>>(answers: T, relabels: TextFixPlan["relabels"]): { answers: T; changed: boolean } {
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(answers)) {
    const map = relabels.get(key);
    const swap = (v: string) => (map?.has(v) ? map.get(v)! : v);
    const next: unknown = !map ? value : typeof value === "string" ? swap(value) : Array.isArray(value) ? value.map((v) => (typeof v === "string" ? swap(v) : v)) : value;
    if (JSON.stringify(next) !== JSON.stringify(value)) changed = true;
    setOwn(out, key, next);
  }
  return { answers: (changed ? out : answers) as T, changed };
}

export interface TextFixResult {
  changes: TextChange[];
  /** Grade rows (current and history) whose answers were relabelled. */
  gradesUpdated: number;
  draftsUpdated: number;
}

const AUDIT_CHANGES = 100;
const clip = (s: string) => (s.length > 300 ? `${s.slice(0, 299)}…` : s);

export const STALE_WORDING = "Someone changed this version since you opened it — reload; nothing was saved.";

/**
 * Fix the wording of a published or frozen version in place. Admin only; audited with every change. `openedAt` is the
 * version's `updatedAt` the page showed: a page opened before another fix is refused, never saved over it.
 */
export function fixVersionText(db: Db, actor: Actor, versionId: number, edited: Rubric, openedAt: Date, now: Date = new Date()): TextFixResult {
  assertAdmin(db, actor);
  return db.transaction(
    (tx) => {
      const row = tx.select().from(rubricVersions).where(eq(rubricVersions.id, versionId)).get();
      if (!row) throw new DomainError("not_found", "Rubric version not found");
      if (row.status === "draft") throw new DomainError("draft_version", "This version is still a draft — edit it in the builder.");
      if (row.updatedAt.getTime() !== openedAt.getTime()) throw new DomainError("stale_version", STALE_WORDING);
      const current = { ...rubricSchema.parse(row.content), version: row.version, status: row.status };
      const plan = planTextFix(current, rubricSchema.parse({ ...edited, version: row.version, status: row.status }));
      if (plan.changes.length === 0) return { changes: [], gradesUpdated: 0, draftsUpdated: 0 };
      const issues = lintRubric(plan.content).filter((i) => i.level === "error");
      if (hasErrors(issues)) throw new RubricInvalidError(`Cannot save: ${issues.map((i) => i.message).join(" ")}`);

      const graded = tx.select({ id: grades.id, taskId: grades.taskId, answers: grades.answers, autoAnswers: grades.autoAnswers }).from(grades).where(eq(grades.rubricVersionId, versionId)).all();
      const assigned = tx.select({ taskId: taskRubric.taskId }).from(taskRubric).where(eq(taskRubric.rubricVersionId, versionId)).all().map((t) => t.taskId);
      // an archived course's grades stay exactly as they were
      for (const taskId of new Set([...graded.map((g) => g.taskId), ...assigned])) assertTaskWritable(tx, taskId);

      const content = { ...plan.content, version: row.version, status: row.status };
      tx.update(rubricVersions).set({ content, contentHash: contentHash(content), updatedAt: now }).where(eq(rubricVersions.id, versionId)).run();
      if (content.title !== current.title) tx.update(rubrics).set({ title: content.title.trim() || "Untitled grading sheet", updatedAt: now }).where(eq(rubrics.id, row.rubricId)).run();

      let gradesUpdated = 0;
      let draftsUpdated = 0;
      if (plan.relabels.size > 0) {
        for (const g of graded) {
          const answers = relabelAnswers(g.answers, plan.relabels);
          const auto = g.autoAnswers ? relabelAnswers(g.autoAnswers, plan.relabels) : null;
          if (!answers.changed && !auto?.changed) continue;
          tx.update(grades).set({ answers: answers.answers, ...(auto?.changed ? { autoAnswers: auto.answers } : {}) }).where(eq(grades.id, g.id)).run();
          gradesUpdated += 1;
        }
        const drafts = assigned.length > 0 ? tx.select().from(gradeDrafts).where(inArray(gradeDrafts.taskId, assigned)).all() : [];
        for (const d of drafts) {
          const fixed = relabelAnswers(d.answers as Record<string, AnswerValue>, plan.relabels);
          if (!fixed.changed) continue;
          tx.update(gradeDrafts).set({ answers: fixed.answers }).where(eq(gradeDrafts.id, d.id)).run();
          draftsUpdated += 1;
        }
      }
      audit(
        tx,
        {
          actorId: actor.id,
          action: "rubric.text_fix",
          target: `rubric_version:${versionId}`,
          meta: {
            rubricId: row.rubricId,
            version: row.version,
            changes: plan.changes.slice(0, AUDIT_CHANGES).map((c) => ({ where: c.where, before: clip(c.before), after: clip(c.after) })),
            more: Math.max(0, plan.changes.length - AUDIT_CHANGES),
            gradesUpdated,
            draftsUpdated,
          },
        },
        now,
      );
      return { changes: plan.changes, gradesUpdated, draftsUpdated };
    },
    { behavior: "immediate" },
  );
}

/** For the page: how many grades (current ones) use the version, so the admin knows what the fix touches. */
export function gradesOnVersion(db: Pick<Db, "select">, versionId: number): number {
  return db.select({ n: count() }).from(grades).where(and(eq(grades.rubricVersionId, versionId), eq(grades.isCurrent, true))).get()?.n ?? 0;
}
