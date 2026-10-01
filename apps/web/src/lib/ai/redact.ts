/**
 * What must never reach an AI provider (PLAN §3 "AI": "only code, screenshots, student code — never names/emails";
 * S5 brief: never names, emails, Moodle ids or student codes). Everything that goes into a prompt passes through
 * `redactText` first. Known identities are replaced exactly; generic patterns catch what the context didn't list.
 */
export interface Identity {
  fullName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  /** The 6-digit student code. */
  code?: string | null;
  moodleUserId?: number | null;
  username?: string | null;
}

export interface RedactionContext {
  student: Identity;
  grader?: Identity;
  /** Anyone else whose name or code may appear in a submission (e.g. similarity peers). */
  others?: Identity[];
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
/** Course-style package/folder names: `ias0220_123456` → `ias0220_<student>`. */
const COURSE_CODE = /\b([a-z]{2,5}\d{3,4})[_-]\d{4,}\b/gi;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function words(name: string | null | undefined): string[] {
  return (name ?? "")
    .split(/[\s,]+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 3);
}

function replaceAllWords(text: string, values: string[], replacement: string): string {
  let out = text;
  for (const v of [...new Set(values)].sort((a, b) => b.length - a.length)) {
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escape(v)}(?![\\p{L}\\p{N}])`, "giu"), replacement);
  }
  return out;
}

export function redactText(text: string, ctx: RedactionContext): string {
  let out = text.replace(EMAIL, "<email>").replace(COURSE_CODE, "$1_<student>");
  const people: [Identity, string][] = [
    [ctx.student, "student"],
    ...(ctx.grader ? ([[ctx.grader, "grader"]] as [Identity, string][]) : []),
    ...(ctx.others ?? []).map((o): [Identity, string] => [o, "student"]),
  ];
  for (const [p, label] of people) {
    // longer identifiers first: usernames and codes, then name parts
    const codes = [p.code, p.username, p.moodleUserId != null ? String(p.moodleUserId) : null].filter((v): v is string => Boolean(v) && String(v).length >= 3);
    out = replaceAllWords(out, codes as string[], `<${label}-id>`);
    out = replaceAllWords(out, [p.fullName ?? "", ...words(p.fullName), ...words(p.firstName), ...words(p.lastName)].filter(Boolean), `<${label}>`);
  }
  return out;
}

export function redactAll(texts: string[], ctx: RedactionContext): string[] {
  return texts.map((t) => redactText(t, ctx));
}
