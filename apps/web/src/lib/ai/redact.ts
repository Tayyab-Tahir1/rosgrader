/**
 * What must never reach an AI provider (PLAN §3 "AI": "only code, screenshots, student code — never names/emails";
 * S5 brief: never names, emails, Moodle ids or student codes). Everything that goes into a prompt passes through
 * `redactText` first, in two passes:
 *   1. generic patterns that need no list: emails, package metadata (`<maintainer>`, `maintainer=`…), home folders,
 *      shell prompts, course-style folder names (`ias0220_123456`);
 *   2. known identities (the student, the grader, everyone else in the course), matched on diacritic-folded text so
 *      `Jüri Õunapuu` also catches `Juri Ounapuu`, and with common handles derived from the name.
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
  /** Everyone else whose name, code or email may appear in a submission (the rest of the course, similarity peers). */
  others?: Identity[];
}

/** Bounded on every side: an unbounded local part is quadratic on a long alphanumeric run without an "@". */
const EMAIL = /[A-Z0-9._%+-]{1,64}@[A-Z0-9.-]{1,253}\.[A-Z]{2,24}/gi;
const COURSE_CODE = /(?<![a-z0-9])([a-z]{2,5}\d{3,4})[_-]\d{4,}/gi;
const XML_PEOPLE = /(<(?:maintainer|author)\b[^>]*>)([\s\S]*?)(<\/(?:maintainer|author)>)/gi;
const EMAIL_ATTR = /\bemail\s*=\s*("[^"]*"|'[^']*')/gi;
const PY_PEOPLE = /\b(maintainer_email|maintainer|author_email|author)(\s*[=:]\s*)("[^"\n]*"|'[^'\n]*'|[^\n,)\]]+)/gi;
const UNIX_HOME = /(\/(?:home|Users)\/)([^/\s'"<>|]+)/g;
const WIN_HOME = /([A-Za-z]:[\\/]+Users[\\/]+)([^\\/\n'"<>|]+)/g;
const SHELL_PROMPT = /(?<![\w.@-])[a-z_][\w.-]{0,31}@[a-z0-9][\w.-]*(?=\s*[:~$#])/gi;

/** Letters with no decomposed form (NFD leaves them whole), folded to their usual ASCII spelling. */
const SPECIAL_FOLD: Record<string, string> = { ł: "l", ø: "o", đ: "d", ß: "ss", æ: "ae", œ: "oe", þ: "th" };

/** Lower-case, diacritics removed (NFD without combining marks), plus the letters NFD cannot decompose. */
function foldChar(ch: string): string {
  const f = ch.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  return SPECIAL_FOLD[f] ?? f;
}

function fold(text: string): { folded: string; origin: number[] } {
  let folded = "";
  const origin: number[] = [];
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    for (const f of foldChar(ch)) {
      for (let k = 0; k < f.length; k++) origin.push(i);
      folded += f;
    }
    i += ch.length;
  }
  return { folded, origin };
}

const foldWord = (s: string) => [...s].map(foldChar).join("");
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const words = (name: string | null | undefined) =>
  (name ?? "")
    .split(/[\s,]+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2);

interface Wanted {
  /** Folded text to find, or — with `pattern` — the key that de-duplicates the regex source below. */
  value: string;
  /** Regex source over folded text, for matches that are not a fixed string (two name parts side by side). */
  pattern?: string;
  replacement: string;
}

/** What may sit between two parts of one name: space, comma, dot, underscore or hyphen. */
const NAME_GAP = "[\\s,._-]{1,3}";

/**
 * Everything a person could appear as: ids first, then name parts and the handles derived from them. A two-letter
 * name part ("Li", "No", "Ko") is a common word, so it is only matched for the graded student (`shortParts`) and
 * only right next to another of their name parts.
 */
function valuesOf(p: Identity, label: string, shortParts = false): Wanted[] {
  const out: Wanted[] = [];
  const add = (v: string | null | undefined, replacement: string, min = 3) => {
    const f = v ? foldWord(v.trim()) : "";
    if (f.length >= min) out.push({ value: f, replacement });
  };
  for (const id of [p.code, p.username, p.moodleUserId != null ? String(p.moodleUserId) : null]) add(id, `<${label}-id>`);
  add(p.email?.split("@")[0], `<${label}-id>`);
  const given = words(p.firstName)[0] ?? words(p.fullName)[0];
  const family = words(p.lastName).at(-1) ?? words(p.fullName).at(-1);
  add(p.fullName, `<${label}>`);
  const parts = [...new Set([...words(p.fullName), ...words(p.firstName), ...words(p.lastName)].map(foldWord))];
  for (const w of parts) if (w.length >= 3) out.push({ value: w, replacement: `<${label}>` });
  if (shortParts) {
    for (const short of parts.filter((w) => w.length === 2)) {
      for (const other of parts.filter((w) => w !== short)) {
        const pattern = `(?:${escape(short)}${NAME_GAP}${escape(other)}|${escape(other)}${NAME_GAP}${escape(short)})`;
        out.push({ value: pattern, pattern, replacement: `<${label}>` });
      }
    }
  }
  if (given && family && given !== family) {
    const f = foldWord(given);
    const l = foldWord(family);
    for (const h of [`${f}.${l}`, `${f}_${l}`, `${f}-${l}`, `${l}.${f}`, `${l}_${f}`, `${l}-${f}`, `${f}${l}`, `${f[0]}${l}`, `${f[0]}.${l}`, `${l}${f[0]}`]) add(h, `<${label}-id>`);
  }
  return out;
}

function replaceIdentities(text: string, wanted: Wanted[]): string {
  if (wanted.length === 0) return text;
  const { folded, origin } = fold(text);
  const ranges: { start: number; end: number; replacement: string }[] = [];
  for (const w of [...new Map(wanted.map((x) => [x.value, x])).values()]) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${w.pattern ?? escape(w.value)}(?![\\p{L}\\p{N}])`, "gu");
    for (const m of folded.matchAll(re)) {
      const startF = m.index!;
      const endF = startF + m[0].length;
      ranges.push({ start: origin[startF], end: endF < folded.length ? origin[endF] : text.length, replacement: w.replacement });
    }
  }
  // longest match first when two overlap
  ranges.sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start));
  let out = "";
  let at = 0;
  for (const r of ranges) {
    if (r.start < at) continue;
    out += text.slice(at, r.start) + r.replacement;
    at = r.end;
  }
  return out + text.slice(at);
}

function quoted(value: string, inner: string): string {
  const q = value[0];
  return q === '"' || q === "'" ? `${q}${inner}${q}` : inner;
}

/** The generic patterns only (emails, package metadata, home folders…): no list of people needed. */
export function redactGeneric(text: string): string {
  return text
    .replace(EMAIL, "<email>")
    .replace(XML_PEOPLE, "$1<redacted>$3")
    .replace(EMAIL_ATTR, (_m, v: string) => `email=${quoted(v, "<email>").replace(/^(?!["'])(.*)$/, '"$1"')}`)
    .replace(PY_PEOPLE, (_m, key: string, sep: string, v: string) => `${key}${sep}${quoted(v, "<redacted>")}`)
    .replace(UNIX_HOME, "$1<user>")
    .replace(WIN_HOME, "$1<user>")
    .replace(SHELL_PROMPT, "<user>@<host>")
    .replace(COURSE_CODE, "$1_<student>");
}

/**
 * Text the teacher wrote (rubric questions, options, section titles) is not about any student: it only gets the
 * generic patterns, never name redaction — otherwise a classmate called "No" turns the option "No" into `<student>`.
 */
export const redactTeacherText = redactGeneric;

export function redactText(text: string, ctx: RedactionContext): string {
  let out = redactGeneric(text);
  const wanted: Wanted[] = [
    ...valuesOf(ctx.student, "student", true),
    ...(ctx.grader ? valuesOf(ctx.grader, "grader") : []),
    ...(ctx.others ?? []).flatMap((o) => valuesOf(o, "student")),
  ];
  out = replaceIdentities(out, wanted);
  return out;
}

export function redactAll(texts: string[], ctx: RedactionContext): string[] {
  return texts.map((t) => redactText(t, ctx));
}
