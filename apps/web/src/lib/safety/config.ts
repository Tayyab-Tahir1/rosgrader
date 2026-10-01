/** Environment-like map (process.env or a test fixture). */
export type Env = Record<string, string | undefined>;

/**
 * `ROSGRADER_SAFE_MODE` unset or anything other than "0" forces safe mode: nothing in the app can override it.
 * Only an explicit "0" hands the decision to the admin-editable setting (whose default is safe).
 */
export function envForcesSafe(env: Env = process.env): boolean {
  return env.ROSGRADER_SAFE_MODE?.trim() !== "0";
}

const list = (raw: string | undefined) =>
  (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/** Moodle course ids (a sandbox course the user owns) that may receive real writes in safe mode. */
export function safeMoodleCourses(env: Env = process.env): Set<number> {
  return new Set(list(env.ROSGRADER_SAFE_MOODLE_COURSES).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0));
}

/** Spreadsheet ids (a copy the user makes) that may receive appended rows in safe mode. */
export function safeSheetIds(env: Env = process.env): Set<string> {
  return new Set(list(env.ROSGRADER_SAFE_SHEET_IDS));
}

/** The only addresses safe mode delivers to (lower-cased). */
export function safeMailTo(env: Env = process.env): Set<string> {
  return new Set(list(env.ROSGRADER_SAFE_MAIL_TO).map((a) => a.toLowerCase()));
}

/** "abc…xyz" for the settings page: enough to recognise an entry, not enough to copy it. */
export function maskValue(value: string): string {
  if (value.length <= 8) return `${value.slice(0, 1)}…`;
  return `${value.slice(0, 3)}…${value.slice(-3)}`;
}

export function maskEmail(address: string): string {
  const [local, domain] = address.split("@");
  if (!domain) return maskValue(address);
  return `${local.slice(0, 1)}…@${domain}`;
}
