import "server-only";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/db";
import { users } from "@/lib/db/schema";
import { safeNext } from "../redirect";
import { homeFor, startSession } from "../server";
import type { ResolvedIdentity } from "./moodle-identity";
import { admitResolved } from "./relay-provider";

/**
 * Server Functions / Route Handlers only: run the login gate for a verified Uni-ID identity, start the session and
 * say where to go next. Refusals go to /not-invited with the gate's reason.
 */
export async function finishUniIdLogin(resolved: ResolvedIdentity, invite?: string | null, next?: string | null): Promise<{ ok: boolean; redirect: string }> {
  const db = getDb();
  const result = admitResolved(db, resolved, invite ?? null);
  if (!result.ok) return { ok: false, redirect: `/not-invited?reason=${result.reason}` };
  await startSession(result.userId);
  const user = db.select({ role: users.role }).from(users).where(eq(users.id, result.userId)).get();
  return { ok: true, redirect: safeNext(next) ?? homeFor(user ?? { role: "grader" }) };
}
