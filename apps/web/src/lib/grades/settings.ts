import { eq } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { assertAdmin } from "@/lib/auth/authorize";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { type LatePenaltyConfig, taskSettings, tasks } from "@/lib/db/schema";
import { assertTaskWritable } from "@/lib/moodle/course-guard";

export const DEFAULT_LATE_PENALTY: LatePenaltyConfig = { enabled: false, pointsPerDay: 1, cap: null, graceMinutes: 0 };

export interface EffectiveTaskSettings {
  latePenalty: LatePenaltyConfig;
  allowNegative: boolean;
  similarity: { flag: number; strong: number };
  appendToSheet: boolean;
}

/** Task settings with defaults (late penalty off, similarity 0.5 flag / 0.8 strong, no sheet append). */
export function taskSettingsOf(db: Pick<Db, "select">, taskId: number): EffectiveTaskSettings {
  const row = db.select().from(taskSettings).where(eq(taskSettings.taskId, taskId)).get();
  return {
    latePenalty: { ...DEFAULT_LATE_PENALTY, ...(row?.latePenalty ?? {}) },
    allowNegative: row?.allowNegative ?? false,
    similarity: { flag: row?.similarityFlag ?? 0.5, strong: row?.similarityStrong ?? 0.8 },
    appendToSheet: row?.appendToSheet ?? false,
  };
}

export interface TaskMappingInput {
  formUrl: string | null;
  responsesSheetId: string | null;
  specId: string | null;
}

const SHEET_ID = /^[A-Za-z0-9_-]{20,100}$/;
const SPEC_ID = /^[a-z0-9][a-z0-9.-]{0,40}$/;

/** Accept a bare sheet id or a docs.google.com/spreadsheets/d/<id>/… URL. */
export function parseSheetId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const fromUrl = /\/spreadsheets\/d\/([A-Za-z0-9_-]+)/.exec(trimmed)?.[1];
  const id = fromUrl ?? trimmed;
  if (!SHEET_ID.test(id)) throw new DomainError("invalid_sheet", "That does not look like a Google Sheets id or link");
  return id;
}

/** Only Google Forms links (docs.google.com/forms/…) are stored. */
export function parseFormUrl(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new DomainError("invalid_form_url", "Paste the form's full link");
  }
  if (url.protocol !== "https:" || !["docs.google.com", "forms.gle"].includes(url.hostname) || (url.hostname === "docs.google.com" && !url.pathname.startsWith("/forms/"))) {
    throw new DomainError("invalid_form_url", "Only Google Forms links (https://docs.google.com/forms/…) are accepted");
  }
  return url.toString();
}

/** Admin: link a task to its Google Form, responses sheet and checker spec. Audited; archived courses refused. */
export function updateTaskMapping(db: Db, actor: Actor, taskId: number, input: TaskMappingInput, now = new Date()): void {
  const formUrl = input.formUrl ? parseFormUrl(input.formUrl) : null;
  const responsesSheetId = input.responsesSheetId ? parseSheetId(input.responsesSheetId) : null;
  const specId = input.specId?.trim() || null;
  if (specId && !SPEC_ID.test(specId)) throw new DomainError("invalid_spec", "Spec ids look like task-3.1");
  db.transaction((tx) => {
    assertAdmin(tx, actor);
    assertTaskWritable(tx, taskId);
    const before = tx.select().from(tasks).where(eq(tasks.id, taskId)).get()!;
    tx.update(tasks).set({ formUrl, responsesSheetId, specId }).where(eq(tasks.id, taskId)).run();
    audit(
      tx,
      {
        actorId: actor.id,
        action: "task.mapping",
        target: `task:${taskId}`,
        meta: { formUrl: [before.formUrl, formUrl], responsesSheetId: [before.responsesSheetId, responsesSheetId], specId: [before.specId, specId] },
      },
      now,
    );
  });
}

export interface TaskSettingsInput {
  latePenalty?: LatePenaltyConfig;
  allowNegative?: boolean;
  similarity?: { flag: number; strong: number };
  appendToSheet?: boolean;
}

/** Admin: change a task's grading settings (partial update). Audited; archived courses refused. */
export function updateTaskSettings(db: Db, actor: Actor, taskId: number, input: TaskSettingsInput, now = new Date()): EffectiveTaskSettings {
  if (input.similarity) {
    const { flag, strong } = input.similarity;
    if (!(flag > 0 && flag <= 1 && strong > 0 && strong <= 1 && flag <= strong)) {
      throw new DomainError("invalid_threshold", "Thresholds are between 0 and 1, and the flag threshold is not above the strong one");
    }
  }
  if (input.latePenalty) {
    const p = input.latePenalty;
    if (!(p.pointsPerDay >= 0 && p.pointsPerDay <= 100) || !(p.graceMinutes >= 0 && p.graceMinutes <= 7 * 24 * 60) || (p.cap !== null && !(p.cap >= 0 && p.cap <= 1000))) {
      throw new DomainError("invalid_penalty", "Late penalty: points per day 0–100, grace 0–10080 minutes, cap ≥ 0");
    }
  }
  return db.transaction((tx) => {
    assertAdmin(tx, actor);
    assertTaskWritable(tx, taskId);
    const before = taskSettingsOf(tx, taskId);
    const next: EffectiveTaskSettings = {
      latePenalty: input.latePenalty ?? before.latePenalty,
      allowNegative: input.allowNegative ?? before.allowNegative,
      similarity: input.similarity ?? before.similarity,
      appendToSheet: input.appendToSheet ?? before.appendToSheet,
    };
    const row = {
      latePenalty: next.latePenalty,
      allowNegative: next.allowNegative,
      similarityFlag: next.similarity.flag,
      similarityStrong: next.similarity.strong,
      appendToSheet: next.appendToSheet,
      updatedBy: actor.id,
      updatedAt: now,
    };
    tx.insert(taskSettings).values({ taskId, ...row }).onConflictDoUpdate({ target: taskSettings.taskId, set: row }).run();
    audit(tx, { actorId: actor.id, action: "task.settings", target: `task:${taskId}`, meta: { before, after: next } }, now);
    return next;
  });
}
