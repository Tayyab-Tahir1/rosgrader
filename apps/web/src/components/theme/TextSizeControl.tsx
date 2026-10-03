"use client";

import { Check } from "lucide-react";
import { DropdownMenu as Menu } from "radix-ui";
import { type KeyboardEvent, useState } from "react";
import { TEXT_SIZES, type TextSize } from "@/lib/db/appearance-values";
import { cn } from "@/lib/utils";
import { changeAppearance, useAppearance } from "./appearance-client";

export const TEXT_SIZE_LABEL: Record<TextSize, string> = { s: "Small", m: "Medium", l: "Large" };

function useTextSize() {
  const { textSize } = useAppearance();
  const [error, setError] = useState<string | null>(null);
  const choose = (next: TextSize) => {
    if (next === textSize) return;
    changeAppearance({ textSize: next }).then(
      (r) => setError(r.ok ? null : r.error),
      () => setError("Couldn't save the text size; it applies on this device for now."),
    );
  };
  return { textSize, choose, error };
}

/** Profile → Appearance: Small / Medium / Large as a radio group (one tab stop; arrow keys move and choose). */
export function TextSizeControl() {
  const { textSize, choose, error } = useTextSize();
  const onArrow = (e: KeyboardEvent<HTMLDivElement>) => {
    const dir = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    const next = TEXT_SIZES[(TEXT_SIZES.indexOf(textSize) + dir + TEXT_SIZES.length) % TEXT_SIZES.length];
    choose(next);
    e.currentTarget.querySelector<HTMLButtonElement>(`[data-testid="text-size-${next}"]`)?.focus();
  };
  return (
    <div className="grid gap-1.5">
      <div role="radiogroup" aria-label="Text size" onKeyDown={onArrow} className="inline-flex w-fit rounded-[var(--control-radius)] border border-rule bg-sunken p-0.5" data-testid="text-size">
        {TEXT_SIZES.map((s, i) => (
          <button
            key={s}
            type="button"
            role="radio"
            aria-checked={textSize === s}
            tabIndex={textSize === s ? 0 : -1}
            onClick={() => choose(s)}
            className={cn(
              "rounded-[calc(var(--control-radius)-2px)] px-3 py-1 text-ink-2 outline-none hover:text-ink focus-visible:outline-2 focus-visible:outline-focus aria-checked:bg-surface aria-checked:font-medium aria-checked:text-ink aria-checked:shadow-sm",
              ["text-[0.8125rem]", "text-sm", "text-base"][i],
            )}
            data-testid={`text-size-${s}`}
          >
            {TEXT_SIZE_LABEL[s]}
          </button>
        ))}
      </div>
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** The same choice inside the top-bar user menu (stays open so the effect is visible). */
export function TextSizeMenuItems() {
  const { textSize, choose, error } = useTextSize();
  return (
    <Menu.Group aria-label="Text size">
      <Menu.Label className="px-2 pt-1.5 pb-0.5 text-xs font-medium text-ink-3">Text size</Menu.Label>
      <Menu.RadioGroup value={textSize} onValueChange={(v) => choose(v as TextSize)} className="flex gap-0.5 px-1 pb-1" data-testid="menu-text-size">
        {TEXT_SIZES.map((s) => (
          <Menu.RadioItem
            key={s}
            value={s}
            onSelect={(e) => e.preventDefault()}
            className="relative flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-[var(--p-radius-1)] px-2 py-1 text-xs outline-none select-none data-[highlighted]:bg-sunken data-[state=checked]:bg-accent-soft data-[state=checked]:font-medium data-[state=checked]:text-accent"
            data-testid={`menu-text-size-${s}`}
          >
            <Menu.ItemIndicator>
              <Check aria-hidden className="size-3" />
            </Menu.ItemIndicator>
            {TEXT_SIZE_LABEL[s]}
          </Menu.RadioItem>
        ))}
      </Menu.RadioGroup>
      {error && (
        <p role="alert" className="px-2 pb-1 text-xs text-danger">
          {error}
        </p>
      )}
    </Menu.Group>
  );
}
