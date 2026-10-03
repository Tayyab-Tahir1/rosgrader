"use server";

import { requireUser } from "@/lib/auth/server";
import { DomainError } from "@/lib/auth/types";
import { type Appearance, setAppearance } from "@/lib/db/appearance";
import { getDb } from "@/lib/db/db";

export type AppearanceResult = { ok: true; appearance: Appearance } | { ok: false; error: string };

/** Save the signed-in user's own text size and/or code zoom (validated in lib/db/appearance). */
export async function saveAppearanceAction(patch: { textSize?: unknown; codeZoom?: unknown }): Promise<AppearanceResult> {
  const user = await requireUser();
  try {
    const clean: Partial<Appearance> = {};
    if (patch.textSize !== undefined) clean.textSize = patch.textSize as Appearance["textSize"];
    if (patch.codeZoom !== undefined) clean.codeZoom = patch.codeZoom as number;
    return { ok: true, appearance: setAppearance(getDb(), user.id, clean) };
  } catch (error) {
    if (error instanceof DomainError) return { ok: false, error: error.message };
    console.error("appearance save", error instanceof Error ? error.message : "unknown");
    return { ok: false, error: "Couldn't save the setting (internal error); it applies on this device for now." };
  }
}
