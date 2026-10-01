import { DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { type Env, safeMailTo, safeMoodleCourses, safeSheetIds } from "./config";
import { getSafetyMode } from "./mode";

export type OutboundKind = "moodle_write" | "sheet_write" | "mail";

/** Raised when safe mode refuses an outbound action. The message is meant to be shown to the user. */
export class SafeModeBlocked extends DomainError {
  constructor(
    readonly kind: OutboundKind,
    readonly target: string,
    message: string,
  ) {
    super("safe_mode_blocked", message);
    this.name = "SafeModeBlocked";
  }
}

const WHAT: Record<OutboundKind, string> = {
  moodle_write: "Moodle was not changed",
  sheet_write: "the Google Sheet was not changed",
  mail: "the email was not sent",
};

const ALLOWLIST: Record<OutboundKind, string> = {
  moodle_write: "ROSGRADER_SAFE_MOODLE_COURSES",
  sheet_write: "ROSGRADER_SAFE_SHEET_IDS",
  mail: "ROSGRADER_SAFE_MAIL_TO",
};

/** Is `target` on the allowlist for this kind (course id / spreadsheet id / mail address)? */
export function isAllowlisted(kind: OutboundKind, target: string | number, env: Env = process.env): boolean {
  switch (kind) {
    case "moodle_write":
      return safeMoodleCourses(env).has(Number(target));
    case "sheet_write":
      return safeSheetIds(env).has(String(target));
    case "mail":
      return safeMailTo(env).has(String(target).trim().toLowerCase());
  }
}

export function blockedMessage(kind: OutboundKind): string {
  return `Safe mode is on — ${WHAT[kind]}. Only targets listed in ${ALLOWLIST[kind]} receive real writes while safe mode is on.`;
}

/**
 * The single gate for everything that leaves the app and could reach real students: Moodle writes, Google Sheet
 * writes, email. Live mode allows everything; safe mode only the sandbox allowlists. Throws `SafeModeBlocked`.
 */
export function assertOutboundAllowed(
  db: Pick<Db, "select">,
  action: { kind: OutboundKind; target: string | number },
  env: Env = process.env,
): void {
  if (getSafetyMode(db, env).mode === "live") return;
  if (isAllowlisted(action.kind, action.target, env)) return;
  throw new SafeModeBlocked(action.kind, String(action.target), blockedMessage(action.kind));
}

export function isOutboundAllowed(db: Pick<Db, "select">, action: { kind: OutboundKind; target: string | number }, env: Env = process.env): boolean {
  try {
    assertOutboundAllowed(db, action, env);
    return true;
  } catch (error) {
    if (error instanceof SafeModeBlocked) return false;
    throw error;
  }
}
