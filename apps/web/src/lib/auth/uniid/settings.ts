import { eq } from "drizzle-orm";
import { audit } from "@/lib/audit";
import type { Db } from "@/lib/db/db";
import { appSettings } from "@/lib/db/schema";
import { assertAdmin } from "../authorize";
import type { Actor } from "../types";
import { manualLoginForced } from "./config";

const MANUAL_LOGIN = "login.manual_token";

/** The manual "paste your Moodle token link" sign-in (fallback when Microsoft changes its pages). */
export function manualLoginEnabled(db: Pick<Db, "select">): boolean {
  if (manualLoginForced()) return true;
  return db.select().from(appSettings).where(eq(appSettings.key, MANUAL_LOGIN)).get()?.value === "1";
}

export function setManualLogin(db: Db, actor: Actor, enabled: boolean, now: Date = new Date()): void {
  db.transaction(
    (tx) => {
      assertAdmin(tx, actor);
      const value = enabled ? "1" : "0";
      tx.insert(appSettings)
        .values({ key: MANUAL_LOGIN, value, updatedBy: actor.id, updatedAt: now })
        .onConflictDoUpdate({ target: appSettings.key, set: { value, updatedBy: actor.id, updatedAt: now } })
        .run();
      audit(tx, { actorId: actor.id, action: "settings.manual_login", meta: { enabled } }, now);
    },
    { behavior: "immediate" },
  );
}
