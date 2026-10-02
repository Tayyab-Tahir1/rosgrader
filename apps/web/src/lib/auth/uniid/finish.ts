import "server-only";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/db";
import { users } from "@/lib/db/schema";
import { safeNext } from "../redirect";
import { homeFor, startSession } from "../server";
import type { ResolvedIdentity } from "./moodle-identity";
import type { LoginErrorCode } from "./messages";
import { admitRelayIdentity, admitResolved } from "./relay-provider";

/**
 * Server Functions / Route Handlers only: run the login gate for a verified Uni-ID identity, start the session and
 * say where to go next. Refusals go to /not-invited with the gate's reason. With `typedEmail` (relay path) the
 * Moodle profile email must equal it first.
 */
export async function finishUniIdLogin(
  resolved: ResolvedIdentity,
  { invite, next, typedEmail }: { invite?: string | null; next?: string | null; typedEmail?: string },
): Promise<{ ok: true; redirect: string } | { ok: false; redirect?: string; code?: LoginErrorCode }> {
  const db = getDb();
  const result = typedEmail === undefined ? admitResolved(db, resolved, invite ?? null, "manual") : admitRelayIdentity(db, resolved, typedEmail, invite ?? null);
  if (!result.ok) {
    if (result.reason === "typed_email_mismatch") return { ok: false, code: "typed_email_mismatch" };
    if ("useMicrosoft" in result && result.useMicrosoft) return { ok: false, code: "use_microsoft" };
    return { ok: false, redirect: `/not-invited?reason=${result.reason}` };
  }
  await startSession(result.userId, typedEmail === undefined ? "manual" : "uniid");
  const user = db.select({ role: users.role }).from(users).where(eq(users.id, result.userId)).get();
  return { ok: true, redirect: safeNext(next) ?? homeFor(user ?? { role: "grader" }) };
}
