import { eq } from "drizzle-orm";
import { DomainError } from "@/lib/auth/types";
import { type Appearance, isTextSize, isZoom, MAX_ZOOM, MIN_ZOOM, normalizeCodeZoom, normalizeTextSize } from "./appearance-values";
import type { Db } from "./db";
import { users } from "./schema";

export * from "./appearance-values";

/** The user's saved appearance; anything invalid in the row reads as the default. */
export function getAppearance(db: Pick<Db, "select">, userId: number): Appearance {
  const row = db.select({ textSize: users.textSize, codeZoom: users.codeZoom }).from(users).where(eq(users.id, userId)).get();
  return { textSize: normalizeTextSize(row?.textSize), codeZoom: normalizeCodeZoom(row?.codeZoom) };
}

/** Save the user's own text size and/or code zoom. Throws on a value outside the presets/range. */
export function setAppearance(db: Pick<Db, "update" | "select">, userId: number, patch: Partial<Appearance>): Appearance {
  const set: Partial<Appearance> = {};
  if (patch.textSize !== undefined) {
    if (!isTextSize(patch.textSize)) throw new DomainError("invalid_text_size", "Choose Small, Medium or Large.");
    set.textSize = patch.textSize;
  }
  if (patch.codeZoom !== undefined) {
    if (!isZoom(patch.codeZoom)) throw new DomainError("invalid_code_zoom", `Code zoom must be a whole percent between ${MIN_ZOOM} and ${MAX_ZOOM}.`);
    set.codeZoom = patch.codeZoom;
  }
  if (Object.keys(set).length > 0) db.update(users).set(set).where(eq(users.id, userId)).run();
  return getAppearance(db, userId);
}
