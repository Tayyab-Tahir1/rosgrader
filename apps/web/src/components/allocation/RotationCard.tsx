"use client";

import { ExternalLink, History, UsersRound } from "lucide-react";
import Link from "next/link";
import { Popover as PopoverPrimitive } from "radix-ui";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import type { RotationLevel } from "@/lib/allocation/rotation-level";

export interface RotationEntryView {
  taskId: number;
  taskTitle: string;
  graderName: string;
  gradedAt: string | null;
  points: string;
  comment: string | null;
  /** Read-only link to that grade (only for grades the viewer may open). */
  href: string | null;
  /** S46: allocated to that grader on that task, not graded yet (no points or date). */
  assigned: boolean;
}

/**
 * Amber "graded before" chip with a hover card (PLAN §3 rotation). Opens on mouse hover, on keyboard focus and
 * on tap/click; the card lists each earlier task the viewer (or the named grader) graded — or, S46, holds — this student in, plus
 * the student's other graders.
 */
export function RotationCard({
  label,
  shortLabel,
  heading,
  mine,
  others,
  compact = false,
  testId,
  level = "medium",
}: {
  /** Chip text, e.g. "You graded in Task 1, 2". */
  label: string;
  /** Narrow screens (< xl), e.g. "Task 1, 2". */
  shortLabel?: string;
  heading: string;
  mine: RotationEntryView[];
  others: RotationEntryView[];
  compact?: boolean;
  testId?: string;
  /** S27: strong (previous task) red, medium amber, light (three back) a neutral note. */
  level?: RotationLevel;
}) {
  const [open, setOpen] = useState(false);
  const [autoFocus, setAutoFocus] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const contentId = useId();
  const schedule = (next: boolean, ms: number) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(next), ms);
  };
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger
        type="button"
        data-testid={testId}
        data-level={level}
        aria-controls={open ? contentId : undefined}
        onPointerEnter={(e) => e.pointerType === "mouse" && schedule(true, 150)}
        onPointerLeave={(e) => e.pointerType === "mouse" && schedule(false, 200)}
        onFocus={() => {
          setAutoFocus(false);
          schedule(true, 0);
        }}
        onClick={(e) => {
          e.stopPropagation();
          e.preventDefault();
          setAutoFocus(true);
          if (timer.current) clearTimeout(timer.current);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          // Enter/space on the chip must not open the student (the row listens for Enter)
          if (e.key === "Enter" || e.key === " ") e.stopPropagation();
        }}
        className={cn(
          "inline-flex h-[var(--chip-h)] max-w-full items-center gap-1 rounded-[var(--chip-radius)] border border-current/25 px-1.5 text-xs font-medium whitespace-nowrap transition-colors hover:border-current/60",
          level === "strong" && "bg-fail-bg text-fail",
          level === "medium" && "bg-rotation-bg text-rotation",
          level === "light" && "border-dashed bg-sunken text-ink-2",
          compact && "px-1",
        )}
      >
        <History className="size-3 shrink-0" aria-hidden strokeWidth={2.5} />
        {shortLabel && !compact ? (
          <>
            <span className="truncate xl:hidden" aria-hidden>
              {shortLabel}
            </span>
            <span className="truncate max-xl:sr-only">{label}</span>
          </>
        ) : (
          <span className={cn("truncate", compact && "sr-only")}>{label}</span>
        )}
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          id={contentId}
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          onOpenAutoFocus={(e) => {
            if (!autoFocus) e.preventDefault();
          }}
          onPointerEnter={() => timer.current && clearTimeout(timer.current)}
          onPointerLeave={(e) => e.pointerType === "mouse" && schedule(false, 200)}
          onClick={(e) => e.stopPropagation()}
          data-testid="rotation-card"
          className="z-50 w-80 rounded-[var(--panel-radius)] border border-rule-strong bg-raised p-3 text-ink shadow-[0_12px_32px_rgb(0_0_0/0.18)] data-[state=open]:animate-in data-[state=open]:fade-in-0"
        >
          <p className="flex items-center gap-1.5 text-[0.8125rem] font-semibold">
            <History className="size-4 text-rotation" aria-hidden /> {heading}
          </p>
          {mine.length > 0 && (
            <ul className="mt-2 grid gap-2">
              {mine.map((e) => (
                <Entry key={`m${e.taskId}`} entry={e} />
              ))}
            </ul>
          )}
          {others.length > 0 && (
            <p className="mt-3 flex items-start gap-1.5 border-t border-rule pt-2 text-xs text-ink-2">
              <UsersRound className="mt-0.5 size-3.5 shrink-0 text-ink-3" aria-hidden />
              <span>
                Other graders of this student:{" "}
                {others.map((o, i) => (
                  <span key={`o${o.taskId}`}>
                    {i > 0 && " · "}
                    {o.taskTitle} · {o.graderName}
                  </span>
                ))}
              </span>
            </p>
          )}
          <p className="mt-2 text-[0.6875rem] text-ink-3">A reminder, never a block — rotating graders keeps grading fair.</p>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

function Entry({ entry }: { entry: RotationEntryView }): ReactNode {
  return (
    <li className="rounded-[var(--p-radius-1)] border border-rule bg-surface px-2.5 py-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[0.8125rem] font-medium">{entry.taskTitle}</span>
        <span className="font-mono text-xs text-ink-2 tabular-nums">{entry.assigned ? "Assigned, not graded" : `${entry.points} pts`}</span>
      </div>
      <p className="text-xs text-ink-3">
        {entry.graderName}
        {!entry.assigned && ` · ${entry.gradedAt ?? "date unknown"}`}
      </p>
      {entry.comment && <p className="mt-1 line-clamp-2 text-xs text-ink-2">“{entry.comment}”</p>}
      {entry.href && (
        <Link href={entry.href} className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">
          Open that grade <ExternalLink className="size-3" aria-hidden />
        </Link>
      )}
    </li>
  );
}
