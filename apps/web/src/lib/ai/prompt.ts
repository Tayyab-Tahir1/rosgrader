import { z } from "zod";
import { normKey } from "@/lib/checker-client/auto-answers";
import { MAX_REQUESTS, ROWS_PER_REQUEST } from "./ask-rows";
import { stripImageMetadata } from "./image";
import { type ChatImage } from "./providers";
import { type RedactionContext, redactTeacherText, redactText } from "./redact";

/**
 * A rubric row the AI is asked about: one the checker could not decide ("Needs you"), or (S40) one the checker answered,
 * sent with that answer so the AI can confirm or correct it.
 */
export interface AiRow {
  key: string;
  keyNorm: string;
  /** Item title (grid) or question. */
  title: string;
  row: string | null;
  options: string[];
  /** The checker's own note for the row, if any. */
  hint?: string;
  /** One-line evidence from the checks behind the row ("wheel spacing 0.35 m — robot.urdf:42"). */
  evidence: string[];
  /** S40: the checker's own answer for the row (one of `options`) and its confidence, when it gave one. */
  checker?: { option: string; confidence: number | null };
}

export interface AiFile {
  path: string;
  text: string;
}

export interface AiScreenshot {
  name: string;
  mime: string;
  base64: string;
}

export interface PromptInput {
  taskTitle: string;
  rows: AiRow[];
  files: AiFile[];
  screenshots: AiScreenshot[];
  ctx: RedactionContext;
  /** Send the screenshots (the model supports images and the grader agreed). */
  vision: boolean;
}

/** Limits that keep a request small and cheap: ~4 characters per token. */
export const LIMITS = {
  maxPromptTokens: 7000,
  excerptChars: 2500,
  filesChars: 12_000,
  maxImages: 3,
  maxImageBytes: 1_500_000,
  rowsPerRequest: ROWS_PER_REQUEST,
  /** Requests per run; rows past `rowsPerRequest × maxRequests` aren't asked about (lib/ai/ask-rows). */
  maxRequests: MAX_REQUESTS,
} as const;

export const estimateTokens = (text: string) => Math.ceil(text.length / 4);

export const SYSTEM_PROMPT = [
  "You assist a teaching assistant who grades a student's ROS 2 / robotics assignment against a rubric.",
  "A human checks your answers. For each rubric row below choose ONE option from the row's list, or leave the row out when the material doesn't tell you.",
  "Some rows show the automatic checker's answer. Check it against the evidence: give the same option when you agree; when the evidence supports another option, give that one and say what the checker missed.",
  "Use only the evidence provided. Never invent files, values or names. Personal data has been removed from the material — don't try to recover it.",
  'Reply with JSON only (no prose, no code fences): {"suggestions":[{"rowKeyNorm":"<the row id exactly as given>","suggestedOption":"<one option exactly as written>","confidence":<number 0..1>,"reason":"<one or two sentences citing the evidence>"}]}',
].join("\n");

/** Row ids are what the model must echo back; they are the rubric's normalised keys. */
export function rowId(row: Pick<AiRow, "keyNorm" | "key">): string {
  return normKey(row.keyNorm || row.key);
}

/** `text.slice(0, max)` without a trailing partial word. */
function cutAtBoundary(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const at = head.search(/\s\S*$/);
  return at >= max - 128 ? head.slice(0, at) : head;
}

function section(title: string, body: string): string {
  return `## ${title}\n${body}`;
}

export interface BuiltPrompt {
  system: string;
  user: string;
  images: ChatImage[];
  /** What was cut to fit, for the panel ("2 files shortened"). */
  trimmed: string[];
  tokens: number;
}

/**
 * The user message: rubric rows with their options and the checker's evidence, then size-capped file excerpts.
 * All text goes through `redactText`; the token budget is enforced by shortening excerpts, never rows.
 */
export function buildPrompt(input: PromptInput): BuiltPrompt {
  const r = (t: string) => redactText(t, input.ctx);
  const teacher = redactTeacherText;
  const trimmed: string[] = [];
  const rows = input.rows.map((row, i) => {
    const lines = [
      `${i + 1}. id: ${rowId(row)}`,
      `   question: ${teacher(row.row ? `${row.title} — ${row.row}` : row.title)}`,
      `   options: ${row.options.map((o) => JSON.stringify(teacher(o))).join(" | ")}`,
    ];
    if (row.checker) lines.push(`   checker's answer: ${JSON.stringify(teacher(row.checker.option))}${row.checker.confidence === null ? "" : ` (confidence ${Math.round(row.checker.confidence * 100)}%)`}`);
    if (row.hint) lines.push(`   checker note: ${r(row.hint)}`);
    for (const e of row.evidence.slice(0, 4)) lines.push(`   evidence: ${r(e)}`);
    return lines.join("\n");
  });
  const head = [`Task: ${r(input.taskTitle)}`, section("Rubric rows to answer", rows.join("\n"))].join("\n\n");

  const budgetChars = LIMITS.maxPromptTokens * 4 - head.length - SYSTEM_PROMPT.length;
  let used = 0;
  let shortened = 0;
  let dropped = 0;
  const blocks: string[] = [];
  const cap = Math.min(LIMITS.filesChars, Math.max(0, budgetChars));
  for (const f of input.files) {
    // Only the part that can reach the prompt is redacted (the scan is linear, but a 5 MB file is still wasted work);
    // the slice stops at a word boundary so a cut name is never left half-visible.
    const tooLong = f.text.length > LIMITS.excerptChars;
    let text = r(tooLong ? cutAtBoundary(f.text, LIMITS.excerptChars + 512) : f.text);
    if (tooLong || text.length > LIMITS.excerptChars) {
      text = `${text.slice(0, LIMITS.excerptChars)}\n… [shortened]`;
      shortened += 1;
    }
    const block = `### ${r(f.path)}\n${text}`;
    if (used + block.length > cap) {
      dropped += 1;
      continue;
    }
    used += block.length;
    blocks.push(block);
  }
  if (shortened) trimmed.push(`${shortened} file${shortened === 1 ? "" : "s"} shortened`);
  if (dropped) trimmed.push(`${dropped} file${dropped === 1 ? "" : "s"} left out (size cap)`);

  const images: ChatImage[] = [];
  if (input.vision) {
    for (const s of input.screenshots) {
      if (images.length >= LIMITS.maxImages) break;
      if (s.base64.length * 0.75 > LIMITS.maxImageBytes) {
        trimmed.push(`screenshot ${r(s.name)} too large`);
        continue;
      }
      // metadata (EXIF, PNG text chunks…) never goes out; an image that can't be cleaned isn't sent
      const cleaned = stripImageMetadata(Buffer.from(s.base64, "base64"), s.mime);
      if (!cleaned) {
        trimmed.push(`screenshot ${r(s.name)} left out (its metadata can't be removed)`);
        continue;
      }
      images.push({ mime: s.mime, base64: Buffer.from(cleaned).toString("base64") });
    }
  }
  const user = [
    head,
    blocks.length ? section("Files from the submission (excerpts)", blocks.join("\n\n")) : "",
    images.length ? `${images.length} screenshot${images.length === 1 ? " is" : "s are"} attached.` : "",
    "Answer with the JSON object described in the instructions.",
  ]
    .filter(Boolean)
    .join("\n\n");
  return { system: SYSTEM_PROMPT, user, images, trimmed, tokens: estimateTokens(SYSTEM_PROMPT + user) };
}

/** Rows are asked about in small batches to keep each request within the token budget. */
export function batches<T>(items: T[], size: number = LIMITS.rowsPerRequest): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

const suggestionSchema = z.object({
  rowKeyNorm: z.string(),
  suggestedOption: z.string(),
  confidence: z.coerce.number().min(0).max(1).catch(0.5),
  reason: z.string().default(""),
});
const responseSchema = z.object({ suggestions: z.array(z.unknown()).default([]) });

export interface Suggestion {
  rowKeyNorm: string;
  /** The row's option exactly as the sheet spells it. */
  suggestedOption: string;
  confidence: number;
  reason: string;
}

export interface ParsedAnswer {
  suggestions: Suggestion[];
  /** Entries refused: not JSON-shaped, unknown row, or an option that isn't one of the row's. */
  rejected: number;
}

/** Pull the JSON object out of a model reply (it may arrive in a code fence or with a stray sentence). */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const body = (fenced ? fenced[1] : text).trim();
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("no JSON object");
  return JSON.parse(body.slice(start, end + 1));
}

/**
 * Validate a reply against the rows that were asked about: every suggestion must name one of those rows and one of
 * *that row's* options (matched case/space-insensitively, returned in the sheet's own spelling); anything else is
 * rejected. At most one suggestion per row. Throws when the reply isn't the expected JSON at all.
 */
export function parseAnswer(text: string, rows: readonly Pick<AiRow, "keyNorm" | "key" | "options">[]): ParsedAnswer {
  let raw: unknown;
  try {
    raw = extractJson(text);
  } catch {
    throw new Error("The model's answer wasn't valid JSON.");
  }
  const top = responseSchema.safeParse(raw);
  if (!top.success) throw new Error("The model's answer wasn't the expected JSON shape.");
  const byId = new Map(rows.map((row) => [rowId(row), row]));
  const seen = new Set<string>();
  const suggestions: Suggestion[] = [];
  let rejected = 0;
  for (const entry of top.data.suggestions) {
    const s = suggestionSchema.safeParse(entry);
    if (!s.success) {
      rejected += 1;
      continue;
    }
    const id = normKey(s.data.rowKeyNorm);
    const row = byId.get(id);
    const want = normKey(s.data.suggestedOption).toLowerCase();
    const option = row?.options.find((o) => normKey(o).toLowerCase() === want);
    if (!row || option === undefined || seen.has(id)) {
      rejected += 1;
      continue;
    }
    seen.add(id);
    suggestions.push({ rowKeyNorm: id, suggestedOption: option, confidence: s.data.confidence, reason: s.data.reason.trim().slice(0, 600) });
  }
  return { suggestions, rejected };
}
