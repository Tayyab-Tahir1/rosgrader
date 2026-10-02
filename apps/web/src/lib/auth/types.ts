import type { Role } from "@/lib/db/schema";

/** Identity proven by the login provider (Uni-ID relay in production, dev stub locally). */
export interface VerifiedIdentity {
  moodleUserId: number;
  username: string;
  email: string;
  fullName: string;
  moodleToken?: string;
}

export interface IdentityProvider {
  readonly id: string;
  authenticate(input: Record<string, string>): Promise<VerifiedIdentity>;
}

/** The authenticated caller of an admin/grader operation. */
export interface Actor {
  id: number;
  role: Role;
}

export const REFUSAL_REASONS = [
  "not_invited",
  "invite_expired",
  "invite_used",
  "invite_revoked",
  "email_mismatch",
  "deactivated",
  "identity_mismatch",
] as const;
export type RefusalReason = (typeof REFUSAL_REASONS)[number];

export type AdmitResult =
  | { ok: true; userId: number; via: "bootstrap" | "existing" | "invite" }
  | { ok: false; reason: RefusalReason; useMicrosoft?: true };

export class AccessDeniedError extends Error {
  constructor(message = "Admin role required") {
    super(message);
    this.name = "AccessDeniedError";
  }
}

export class DomainError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "DomainError";
  }
}
