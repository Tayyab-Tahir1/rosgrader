import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { assertAdmin, normalizeEmail } from "@/lib/auth/authorize";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { graderEmailLinks, pendingGraders, sheetGradings, users } from "@/lib/db/schema";

/**
 * S26b: "this sheet email is …". TalTech sheet emails are often aliases that match neither the app email nor the
 * Uni-ID username, and many graders have not joined yet (they are Excel names). An admin links such an email to a user
 * or to a pending grader; the plan then matches it like an account email (uploads and syncs alike).
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Reader = Pick<Db, "select">;

export type LinkTarget = { kind: "user"; userId: number } | { kind: "pending"; pendingGraderId: number };

export interface GraderLinkRow {
  id: number;
  email: string;
  /** The user's or the Excel name's display name. */
  target: string;
  targetKind: "user" | "pending";
}

const EMAIL = /^[^\s@]{1,200}@[^\s@]{1,200}$/;

/** Link (or relink) a sheet email; a claimed pending grader is linked as its user. One IMMEDIATE transaction, audited. */
export function addGraderLink(db: Db, actor: Actor, input: { email: string; target: LinkTarget }, now: Date = new Date()): void {
  const email = normalizeEmail(input.email);
  if (!EMAIL.test(email)) throw new DomainError("invalid_email", "That is not an email address.");
  db.transaction(
    (tx) => {
      assertAdmin(tx, actor);
      let userId: number | null = null;
      let pendingGraderId: number | null = null;
      // an account's own email already matches it: a link would be dead (and could shadow it)
      const owner = tx.select({ id: users.id }).from(users).where(sql`lower(trim(${users.email})) = ${email}`).get();
      if (owner) throw new DomainError("email_taken", "That email already belongs to an account — it matches by itself.");
      if (input.target.kind === "user") {
        const u = tx.select({ id: users.id, active: users.active }).from(users).where(eq(users.id, input.target.userId)).get();
        if (!u) throw new DomainError("not_found", "That user was not found.");
        if (!u.active) throw new DomainError("deactivated", "That user is deactivated.");
        userId = u.id;
      } else {
        const p = tx.select().from(pendingGraders).where(eq(pendingGraders.id, input.target.pendingGraderId)).get();
        if (!p) throw new DomainError("not_found", "That grader name was not found.");
        if (p.claimedBy !== null) userId = p.claimedBy;
        else pendingGraderId = p.id;
      }
      const replaced = tx.delete(graderEmailLinks).where(eq(graderEmailLinks.email, email)).run().changes > 0;
      tx.insert(graderEmailLinks).values({ email, userId, pendingGraderId, createdBy: actor.id, createdAt: now }).run();
      audit(tx, { actorId: actor.id, action: "history.grader_link_added", target: `email:${email}`, meta: { userId, pendingGraderId, replaced } }, now);
    },
    { behavior: "immediate" },
  );
}

export function removeGraderLink(db: Db, actor: Actor, linkId: number, now: Date = new Date()): void {
  db.transaction(
    (tx) => {
      assertAdmin(tx, actor);
      const link = tx.select().from(graderEmailLinks).where(eq(graderEmailLinks.id, linkId)).get();
      if (!link) throw new DomainError("not_found", "That link was not found.");
      tx.delete(graderEmailLinks).where(eq(graderEmailLinks.id, linkId)).run();
      audit(tx, { actorId: actor.id, action: "history.grader_link_removed", target: `email:${link.email}`, meta: { userId: link.userId, pendingGraderId: link.pendingGraderId } }, now);
    },
    { behavior: "immediate" },
  );
}

/** Every link with its target's name, by email (admins only). */
export function listGraderLinks(db: Reader, actor: Actor): GraderLinkRow[] {
  assertAdmin(db, actor);
  return db
    .select({ id: graderEmailLinks.id, email: graderEmailLinks.email, userName: users.fullName, pendingName: pendingGraders.excelName, userId: graderEmailLinks.userId })
    .from(graderEmailLinks)
    .leftJoin(users, eq(users.id, graderEmailLinks.userId))
    .leftJoin(pendingGraders, eq(pendingGraders.id, graderEmailLinks.pendingGraderId))
    .orderBy(asc(graderEmailLinks.email))
    .all()
    .map((l) => ({ id: l.id, email: l.email, target: l.userName ?? l.pendingName ?? "—", targetKind: l.userId !== null ? ("user" as const) : ("pending" as const) }));
}

/** What the "This is…" picker offers: active app users and the course's unclaimed Excel names. */
export function linkTargets(db: Reader, courseId: number): { users: { id: number; name: string }[]; pending: { id: number; name: string }[] } {
  return {
    users: db.select({ id: users.id, name: users.fullName }).from(users).where(eq(users.active, true)).orderBy(asc(users.fullName)).all(),
    pending: db
      .select({ id: pendingGraders.id, name: pendingGraders.excelName })
      .from(pendingGraders)
      .where(and(eq(pendingGraders.courseId, courseId), isNull(pendingGraders.claimedBy)))
      .orderBy(asc(pendingGraders.excelName))
      .all(),
  };
}

/** For the plan: normalised email → its link target. */
export function linksByEmail(db: Reader): Map<string, { userId: number | null; pendingGraderId: number | null }> {
  return new Map(db.select().from(graderEmailLinks).all().map((l) => [l.email, { userId: l.userId, pendingGraderId: l.pendingGraderId }]));
}

/** On claim (inside the redeeming transaction): the pending grader's links become the user's. */
export function moveLinksToUser(tx: Tx, pendingGraderId: number, userId: number): number {
  return tx.update(graderEmailLinks).set({ userId, pendingGraderId: null }).where(eq(graderEmailLinks.pendingGraderId, pendingGraderId)).run().changes;
}

/**
 * First sign-in (inside the admitting transaction): imported rows kept under exactly the account's email, with no
 * user or pending grader, become the user's. Audited when any move. It trusts the sheet's grader email column (typed
 * by the grader in the form) and the account email (set from Moodle or Microsoft, never typed at sign-up).
 */
export function attachRowsByAccountEmail(tx: Tx, userId: number, email: string, now: Date): number {
  const key = normalizeEmail(email);
  if (!key) return 0;
  const ids = tx
    .select({ id: sheetGradings.id })
    .from(sheetGradings)
    .where(and(isNull(sheetGradings.graderUserId), isNull(sheetGradings.pendingGraderId), sql`lower(trim(${sheetGradings.graderLabel})) = ${key}`))
    .all()
    .map((r) => r.id);
  if (ids.length === 0) return 0;
  tx.update(sheetGradings).set({ graderUserId: userId, updatedAt: now }).where(inArray(sheetGradings.id, ids)).run();
  audit(tx, { actorId: userId, action: "history.sheet_rows_attached", target: `user:${userId}`, meta: { email: key, rows: ids.length } }, now);
  return ids.length;
}
