"use client";

import { CodeZoomControl } from "./CodeZoomControl";
import { TextSizeControl } from "./TextSizeControl";

/** Profile → Appearance: app text size and the separate code-viewer zoom, saved to the account on change. */
export function AppearanceSettings() {
  return (
    <section id="appearance" aria-labelledby="appearance-title" className="grid max-w-xl gap-4 rounded-[var(--panel-radius)] border border-rule p-4" data-testid="appearance">
      <div>
        <h2 id="appearance-title" className="text-sm font-semibold">
          Appearance
        </h2>
        <p className="mt-1 text-[0.8125rem] text-ink-2">Saved to your account, so it follows you to other devices. Changes apply at once.</p>
      </div>
      <div className="grid gap-1.5">
        <span className="text-[0.8125rem] font-medium">Text size</span>
        <TextSizeControl />
      </div>
      <div className="grid gap-1.5">
        <span className="text-[0.8125rem] font-medium">Code and file viewer</span>
        <div className="flex flex-wrap items-center gap-3">
          <CodeZoomControl />
          <span className="text-xs text-ink-3">Separate from the text size. Inside a code viewer, Ctrl/Cmd + and − work too.</span>
        </div>
      </div>
    </section>
  );
}
