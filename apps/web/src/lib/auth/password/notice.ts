import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db/db";
import { users } from "@/lib/db/schema";
import { enqueueMail } from "@/lib/mail/outbox";
import type { TemplateData } from "@/lib/mail/templates";
import { baseUrl } from "../invites";

export type SecurityEvent = TemplateData<"security_notice">["event"];

/** Queue a security notice to the account's stored email (never a typed login). The caller kicks the mail worker. */
export function queueSecurityNotice(tx: Pick<Db, "insert" | "select">, userId: number, event: SecurityEvent, actorId: number | null, now: Date): void {
  const to = tx.select({ email: users.email }).from(users).where(eq(users.id, userId)).get()?.email;
  if (!to) return;
  const actorName = actorId === null || actorId === userId ? null : (tx.select({ name: users.fullName }).from(users).where(eq(users.id, actorId)).get()?.name ?? "An admin");
  enqueueMail(tx, to, "security_notice", { event, actorName, link: `${baseUrl()}/profile` }, { createdBy: actorId }, now);
}
