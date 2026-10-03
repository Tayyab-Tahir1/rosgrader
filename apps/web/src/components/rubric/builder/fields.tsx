"use client";

import { ArrowDown, ArrowUp, GripVertical, Trash2 } from "lucide-react";
import { type ComponentProps, useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { POINTS_LIMIT } from "@/lib/rubrics/model";
import { cn } from "@/lib/utils";

export function Field({ label, className, hint, ...props }: { label: string; hint?: string } & ComponentProps<"input">) {
  const id = useId();
  return (
    <div className={cn("grid gap-1", className)}>
      <Label htmlFor={id} className="text-xs text-ink-2">
        {label}
      </Label>
      <Input id={id} {...props} />
      {hint && <p className="text-[0.6875rem] text-ink-3">{hint}</p>}
    </div>
  );
}

export function AreaField({ label, className, ...props }: { label: string } & ComponentProps<"textarea">) {
  const id = useId();
  return (
    <div className={cn("grid gap-1", className)}>
      <Label htmlFor={id} className="text-xs text-ink-2">
        {label}
      </Label>
      <Textarea id={id} rows={2} {...props} />
    </div>
  );
}

/**
 * Points for one option: positive earns, negative is a penalty. Enter / Shift+Enter jump to the next / previous points
 * field of the sheet (fast entry down a column of options without tabbing through the move and remove buttons).
 */
export function PointsInput({ value, onChange, label, disabled, id }: { value: number; onChange: (v: number) => void; label: string; disabled?: boolean; id?: string }) {
  return (
    <Input
      id={id}
      type="number"
      inputMode="decimal"
      step="0.5"
      min={-POINTS_LIMIT}
      max={POINTS_LIMIT}
      value={Number.isFinite(value) ? value : 0}
      aria-label={id ? undefined : label}
      aria-keyshortcuts="Enter Shift+Enter"
      data-points-input=""
      disabled={disabled}
      onChange={(e) => {
        const n = e.target.valueAsNumber;
        // The sheet schema allows ±POINTS_LIMIT per option; clamp here so autosave never sends an invalid sheet.
        onChange(Number.isFinite(n) ? Math.min(POINTS_LIMIT, Math.max(-POINTS_LIMIT, n)) : 0);
      }}
      onKeyDown={(e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        const all = [...document.querySelectorAll<HTMLInputElement>("input[data-points-input]:not(:disabled)")];
        const next = all[all.indexOf(e.currentTarget) + (e.shiftKey ? -1 : 1)];
        next?.focus();
        next?.select();
      }}
      className={cn("h-8 w-20 px-2 text-right font-mono text-xs tabular-nums", value < 0 && "text-fail", value > 0 && "text-pass")}
    />
  );
}

export function IconButton({ label, className, children, ...props }: { label: string } & ComponentProps<"button">) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cn(
        "inline-flex size-8 shrink-0 items-center justify-center rounded-[var(--p-radius-1)] text-ink-3 transition-colors hover:bg-sunken hover:text-ink disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-4",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

/** Keyboard reordering (the drag handle's accessible alternative) + delete. */
export function MoveButtons({ what, index, count, onMove, onRemove, disabled }: { what: string; index: number; count: number; onMove: (to: number) => void; onRemove?: () => void; disabled?: boolean }) {
  return (
    <span className="flex items-center">
      <IconButton label={`Move ${what} up`} disabled={disabled || index === 0} onClick={() => onMove(index - 1)}>
        <ArrowUp aria-hidden />
      </IconButton>
      <IconButton label={`Move ${what} down`} disabled={disabled || index === count - 1} onClick={() => onMove(index + 1)}>
        <ArrowDown aria-hidden />
      </IconButton>
      {onRemove && (
        <IconButton label={`Delete ${what}`} disabled={disabled} onClick={onRemove} className="hover:bg-fail-bg hover:text-fail">
          <Trash2 aria-hidden />
        </IconButton>
      )}
    </span>
  );
}

export function DragHandle({ label, onArm }: { label: string; onArm: (armed: boolean) => void }) {
  return (
    <span
      aria-hidden
      title={`Drag to reorder ${label}`}
      onPointerDown={() => onArm(true)}
      onPointerUp={() => onArm(false)}
      className="inline-flex size-8 shrink-0 cursor-grab items-center justify-center rounded-[var(--p-radius-1)] text-ink-3 hover:bg-sunken hover:text-ink active:cursor-grabbing"
    >
      <GripVertical className="size-4" />
    </span>
  );
}

export function Checkbox({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-ink-2">
      <input id={id} type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="size-4 accent-[var(--accent)]" />
      <label htmlFor={id}>{label}</label>
    </span>
  );
}
