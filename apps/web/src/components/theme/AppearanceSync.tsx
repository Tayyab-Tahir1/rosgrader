"use client";

import { useLayoutEffect } from "react";
import type { TextSize } from "@/lib/db/appearance-values";
import { isSavingAppearance } from "./appearance-client";
import { applyAppearance, currentAppearance } from "./text-script";

/**
 * The client-side twin of AppearanceScript: an inline script only runs on a full page load, so after a client-side
 * navigation into the app (e.g. straight after signing in) the saved values are applied here — in a layout effect,
 * i.e. before the browser paints the new content.
 */
export function AppearanceSync({ textSize, codeZoom }: { textSize: TextSize; codeZoom: number }) {
  useLayoutEffect(() => {
    if (isSavingAppearance()) return;
    const now = currentAppearance();
    if (now.textSize !== textSize || now.codeZoom !== codeZoom) applyAppearance({ textSize, codeZoom });
  }, [textSize, codeZoom]);
  return null;
}
