import { and, eq, or, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/db";
import { users } from "@/lib/db/schema";
import { normalizeEmail } from "../authorize";
import { findInviteByToken, inviteStatus } from "../invites";

/**
 * Could this typed email be admitted by the login gate? Checked **before** the relay is contacted, so the relay
 * never becomes an open oracle for arbitrary TalTech accounts (password spraying from our IP, Entra lockouts).
 * Mirrors gate.ts: active user (stored email or Moodle username) · bootstrap email while no admin exists · valid
 * invite (and its bound email).
 * The final gate still runs on the Moodle identity; this is only a cheap front door.
 */
export function mayStartUniId(db: Pick<Db, "select">, typedEmail: string, inviteToken?: string | null, now: Date = new Date()): boolean {
  const email = normalizeEmail(typedEmail);
  if (!email) return false;
  const active = db
    .select({ id: users.id })
    .from(users)
    .where(and(or(sql`lower(${users.email}) = ${email}`, sql`lower(${users.username}) = ${email}`), eq(users.active, true)))
    .get();
  if (active) return true;

  const bootstrap = process.env.ROSGRADER_BOOTSTRAP_ADMIN_EMAIL;
  if (bootstrap && normalizeEmail(bootstrap) === email) {
    const anyAdmin = db.select({ id: users.id }).from(users).where(eq(users.role, "admin")).get();
    if (!anyAdmin) return true;
  }

  if (!inviteToken) return false;
  const invite = findInviteByToken(db, inviteToken);
  if (!invite || inviteStatus(invite, now) !== "pending") return false;
  const creator = db.select({ role: users.role, active: users.active }).from(users).where(eq(users.id, invite.createdBy)).get();
  if (!creator?.active || creator.role !== "admin") return false;
  return !invite.boundEmail || normalizeEmail(invite.boundEmail) === email;
}
