import { createHash } from "node:crypto";
import { normalizeEmail } from "./authorize";
import type { IdentityProvider, VerifiedIdentity } from "./types";

/** Synthetic identities offered by the dev login stub. Never real people. */
export const DEV_IDENTITIES: readonly VerifiedIdentity[] = [
  { moodleUserId: 900001, username: "admin.bootstrap", email: "admin.bootstrap@example.test", fullName: "Admin Bootstrap" },
  { moodleUserId: 900002, username: "grader.alpha", email: "grader.alpha@example.test", fullName: "Grader Alpha" },
  { moodleUserId: 900003, username: "grader.bravo", email: "grader.bravo@example.test", fullName: "Grader Bravo" },
  { moodleUserId: 900004, username: "student.01", email: "student.01@example.test", fullName: "Student 01" },
];

export function devLoginEnabled(): boolean {
  return process.env.NODE_ENV !== "production" && process.env.ROSGRADER_DEV_LOGIN === "1";
}

function assertDevLoginAllowed(): void {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Dev login is impossible in production");
  }
  if (process.env.ROSGRADER_DEV_LOGIN !== "1") {
    throw new Error("Dev login is disabled (set ROSGRADER_DEV_LOGIN=1)");
  }
}

function syntheticIdentity(email: string): VerifiedIdentity {
  const local = email.split("@")[0];
  const digest = createHash("sha256").update(email).digest().readUInt32BE(0);
  const fullName = local
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(" ");
  return { moodleUserId: 1_000_000 + (digest % 8_000_000), username: local, email, fullName: fullName || local };
}

/** Development stand-in for the Uni-ID relay: trusts the typed email. Throws when not allowed. */
export class DevIdentityProvider implements IdentityProvider {
  readonly id = "dev";

  constructor() {
    assertDevLoginAllowed();
  }

  async authenticate(input: Record<string, string>): Promise<VerifiedIdentity> {
    assertDevLoginAllowed();
    const email = normalizeEmail(input.email ?? "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error("Enter a valid email address");
    }
    return DEV_IDENTITIES.find((i) => i.email === email) ?? syntheticIdentity(email);
  }
}
