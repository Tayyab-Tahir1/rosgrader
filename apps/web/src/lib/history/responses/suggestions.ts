import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { assertAdmin, normalizeEmail } from "@/lib/auth/authorize";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { graderEmailLinks, graderLinkSuggestions, sheetGradings, users } from "@/lib/db/schema";
import { type Tx, writeLink } from "./links";

/**
 * S26b: imported rows kept under exactly an account's email. They become the account's only when that email is
 * vouched for (Microsoft's tenant-pinned directory, or the invite's admin-typed email). A Moodle profile email is
 * editable by its owner, who could set it to another grader's sheet alias: then the admin gets a suggestion to confirm
 * (link + attach) or dismiss, and the rows stay labels until then.
 */

type Reader = Pick<Db, "select">;

export interface LinkSuggestionRow {
  id: number;
  email: string;
  /** The account's display name and username (Moodle / Uni-ID), for the admin to check. */
  user: string;
  username: string;
  /** Rows still kept under the email as a label. */
  rows: number;
}

function labelRowIds(tx: Reader, email: string): number[] {
  return tx
    .select({ id: sheetGradings.id })
    .from(sheetGradings)
    .where(and(isNull(sheetGradings.graderUserId), isNull(sheetGradings.pendingGraderId), sql`lower(trim(${sheetGradings.graderLabel})) = ${email}`))
    .all()
    .map((r) => r.id);
}

/** Inside the caller's transaction: label rows under `email` become `userId`'s, audited (by `actorId`) when any move. */
function attachRows(tx: Tx, actorId: number, userId: number, email: string, now: Date): number {
  const ids = labelRowIds(tx, email);
  if (ids.length === 0) return 0;
  tx.update(sheetGradings).set({ graderUserId: userId, updatedAt: now }).where(inArray(sheetGradings.id, ids)).run();
  audit(tx, { actorId, action: "history.sheet_rows_attached", target: `user:${userId}`, meta: { email, rows: ids.length } }, now);
  return ids.length;
}

/** First sign-in (inside the admitting transaction): attach when vouched, else suggest a link when any rows match. */
export function noteAccountEmail(tx: Tx, userId: number, email: string, vouched: boolean, now: Date): void {
  const key = normalizeEmail(email);
  if (!key) return;
  if (vouched) {
    attachRows(tx, userId, userId, key, now);
    return;
  }
  const rows = labelRowIds(tx, key).length;
  if (rows === 0) return;
  tx.insert(graderLinkSuggestions).values({ userId, email: key, rows, createdAt: now }).run();
  audit(tx, { actorId: userId, action: "history.link_suggested", target: `user:${userId}`, meta: { email: key, rows } }, now);
}

/** Open suggestions with the current row counts (admins only). */
export function listLinkSuggestions(db: Reader, actor: Actor): LinkSuggestionRow[] {
  assertAdmin(db, actor);
  return db
    .select({ id: graderLinkSuggestions.id, email: graderLinkSuggestions.email, user: users.fullName, username: users.username })
    .from(graderLinkSuggestions)
    .innerJoin(users, eq(users.id, graderLinkSuggestions.userId))
    .where(isNull(graderLinkSuggestions.resolvedAt))
    .orderBy(asc(graderLinkSuggestions.createdAt), asc(graderLinkSuggestions.id))
    .all()
    .map((s) => ({ ...s, rows: labelRowIds(db, s.email).length }));
}

/** One IMMEDIATE transaction on an open suggestion (admins only). */
function resolve(db: Db, actor: Actor, id: number, act: (tx: Tx, s: typeof graderLinkSuggestions.$inferSelect) => void): void {
  db.transaction(
    (tx) => {
      assertAdmin(tx, actor);
      const s = tx
        .select()
        .from(graderLinkSuggestions)
        .where(and(eq(graderLinkSuggestions.id, id), isNull(graderLinkSuggestions.resolvedAt)))
        .get();
      if (!s) throw new DomainError("not_found", "That suggestion was not found.");
      act(tx, s);
    },
    { behavior: "immediate" },
  );
}

/** Link the email to the account and attach its label rows; audited by the admin. */
export function confirmLinkSuggestion(db: Db, actor: Actor, id: number, now: Date = new Date()): void {
  resolve(db, actor, id, (tx, s) => {
    const user = tx.select({ active: users.active }).from(users).where(eq(users.id, s.userId)).get();
    if (!user?.active) throw new DomainError("deactivated", "That user is deactivated.");
    // an admin already said who this email is ("This is…"): a stale suggestion must not silently replace that
    const linked = tx.select({ id: graderEmailLinks.id }).from(graderEmailLinks).where(eq(graderEmailLinks.email, s.email)).get();
    if (linked) throw new DomainError("already_linked", "That email is already linked — remove its link first, or dismiss this suggestion.");
    writeLink(tx, actor, s.email, { userId: s.userId, pendingGraderId: null }, now);
    const rows = attachRows(tx, actor.id, s.userId, s.email, now);
    tx.update(graderLinkSuggestions).set({ resolvedAt: now, resolution: "linked", resolvedBy: actor.id }).where(eq(graderLinkSuggestions.id, s.id)).run();
    audit(tx, { actorId: actor.id, action: "history.link_suggestion_confirmed", target: `user:${s.userId}`, meta: { email: s.email, rows } }, now);
  });
}

/** Leave the rows as labels; audited. */
export function dismissLinkSuggestion(db: Db, actor: Actor, id: number, now: Date = new Date()): void {
  resolve(db, actor, id, (tx, s) => {
    tx.update(graderLinkSuggestions).set({ resolvedAt: now, resolution: "dismissed", resolvedBy: actor.id }).where(eq(graderLinkSuggestions.id, s.id)).run();
    audit(tx, { actorId: actor.id, action: "history.link_suggestion_dismissed", target: `user:${s.userId}`, meta: { email: s.email } }, now);
  });
}
