import { sha256 } from "@/lib/crypto";
import { ClientLimiter } from "../uniid/client-limit";

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

/**
 * S33 limiters (in memory, single web process). They run before any password hash. Per-login keys are hashed
 * (`loginKey`), so the maps never hold typed logins.
 */
const LIMITS = {
  signInClient: [20, 15 * MIN],
  signInLogin: [10, 15 * MIN],
  code: [5, 5 * MIN],
  forgotClient: [5, HOUR],
  forgotLogin: [3, HOUR],
  setupConfirm: [10, 15 * MIN],
  /** Failed authenticator codes per user per day (fix item 3). */
  codeDaily: [20, 24 * HOUR],
  /** Profile re-authentication (change password, two-step change/off) per user; its own namespace (fix item 6). */
  reauth: [10, 15 * MIN],
  /** Invite-accept and password-link submissions per client (fix item 2). */
  inviteClient: [10, 15 * MIN],
  linkClient: [10, 15 * MIN],
} as const;

export type PasswordLimit = keyof typeof LIMITS;

const globalForLimits = globalThis as unknown as { rosgraderPasswordLimits?: Map<PasswordLimit, ClientLimiter> };

export function passwordLimiter(name: PasswordLimit): ClientLimiter {
  globalForLimits.rosgraderPasswordLimits ??= new Map();
  let limiter = globalForLimits.rosgraderPasswordLimits.get(name);
  if (!limiter) {
    limiter = new ClientLimiter(...LIMITS[name]);
    globalForLimits.rosgraderPasswordLimits.set(name, limiter);
  }
  return limiter;
}

/** Tests only: forget every hit. */
export function resetPasswordLimits(): void {
  globalForLimits.rosgraderPasswordLimits = new Map();
}

/** The per-login limiter key: a hash, never the typed text. */
export function loginKey(login: string): string {
  return `login:${sha256(login)}`;
}
