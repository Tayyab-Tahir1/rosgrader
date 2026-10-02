import { eq } from "drizzle-orm";
import { audit } from "@/lib/audit";
import type { Db } from "@/lib/db/db";
import { appSettings } from "@/lib/db/schema";
import { assertAdmin } from "./authorize";
import { microsoftEnabled } from "./microsoft/config";
import type { Actor } from "./types";

const KEYS = { password: "login.password", guided: "login.guided_step" } as const;
export type SignInOption = keyof typeof KEYS;

export interface SignInOptions {
  /** Sign in with Microsoft is configured on this server. */
  microsoft: boolean;
  /** The Uni-ID email + password form (the relay). */
  password: boolean;
  /** Show a Microsoft page the relay can't handle to the user (otherwise: hand off to Microsoft). */
  guided: boolean;
}

function stored(db: Pick<Db, "select">, option: SignInOption): string | undefined {
  return db.select().from(appSettings).where(eq(appSettings.key, KEYS[option])).get()?.value;
}

/**
 * Admin → Settings → Sign-in options. With Microsoft configured, password sign-in is on and the guided step off unless
 * an admin changes them. Without it, nothing else can sign people in, so both stay on (today's behaviour).
 */
export function signInOptions(db: Pick<Db, "select">, microsoft: boolean = microsoftEnabled()): SignInOptions {
  if (!microsoft) return { microsoft, password: true, guided: true };
  return { microsoft, password: stored(db, "password") !== "0", guided: stored(db, "guided") === "1" };
}

export function setSignInOption(db: Db, actor: Actor, option: SignInOption, enabled: boolean, now: Date = new Date()): void {
  db.transaction(
    (tx) => {
      assertAdmin(tx, actor);
      const value = enabled ? "1" : "0";
      tx.insert(appSettings)
        .values({ key: KEYS[option], value, updatedBy: actor.id, updatedAt: now })
        .onConflictDoUpdate({ target: appSettings.key, set: { value, updatedBy: actor.id, updatedAt: now } })
        .run();
      audit(tx, { actorId: actor.id, action: "settings.signin", meta: { option, enabled } }, now);
    },
    { behavior: "immediate" },
  );
}
