"use client";

import { useSyncExternalStore } from "react";
import { type Appearance, DEFAULT_APPEARANCE } from "@/lib/db/appearance-values";
import { type AppearanceResult, saveAppearanceAction } from "./actions";
import { applyAppearance, currentAppearance } from "./text-script";

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-text", "data-code-zoom"] });
  return () => observer.disconnect();
}
// a string snapshot: stable between renders while nothing changed
const snapshot = () => {
  const a = currentAppearance();
  return `${a.textSize}.${a.codeZoom}`;
};
const serverSnapshot = () => `${DEFAULT_APPEARANCE.textSize}.${DEFAULT_APPEARANCE.codeZoom}`;

/** The appearance <html> shows now; re-renders when any control changes it. */
export function useAppearance(): Appearance {
  const [t, z] = useSyncExternalStore(subscribe, snapshot, serverSnapshot).split(".");
  return { textSize: t as Appearance["textSize"], codeZoom: Number(z) };
}

// saves run one after another, so quick clicks (A+ A+ A+) land in the order they were made
let queue: Promise<unknown> = Promise.resolve();
let inFlight = 0;

/** A change is applied here but not saved yet (the server's copy is older than what the page shows). */
export const isSavingAppearance = (): boolean => inFlight > 0;

/** Apply a change on this page at once, then save it to the account. */
export function changeAppearance(patch: Partial<Appearance>): Promise<AppearanceResult> {
  applyAppearance({ ...currentAppearance(), ...patch });
  inFlight += 1;
  const saved = queue.then(
    () => saveAppearanceAction(patch),
    () => saveAppearanceAction(patch),
  );
  queue = saved.catch(() => undefined).finally(() => (inFlight -= 1));
  return saved;
}
