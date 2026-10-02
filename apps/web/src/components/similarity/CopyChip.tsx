import { Copy } from "lucide-react";
import { cn } from "@/lib/utils";

const TONE = { flag: "bg-warn-bg text-warn", strong: "bg-fail-bg text-fail" } as const;
const BASE = "inline-flex h-[var(--chip-h)] shrink-0 items-center gap-1 rounded-[var(--chip-radius)] border border-current/20 px-1.5 text-xs font-medium whitespace-nowrap";

/** "Possible copying (N students)" — the grading sheet's header chip; opens the compare view. */
export function CopyButtonChip({ students, strong, onClick }: { students: number; strong?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-testid="copy-chip"
      title="Open the side-by-side comparison"
      className={cn(BASE, "cursor-pointer outline-none hover:border-current/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus", TONE[strong ? "strong" : "flag"])}
    >
      <Copy className="size-3" aria-hidden strokeWidth={2.5} />
      Possible copying ({students} student{students === 1 ? "" : "s"})
    </button>
  );
}

/**
 * "Copy group of N" for lists (queue, review list, admin similarity). The members are listed on hover or focus
 * (tooltip text) and for screen readers.
 */
export function CopyGroupChip({ size, members, strong, className }: { size: number; members: string[]; strong?: boolean; className?: string }) {
  const list = members.join(", ");
  return (
    <span
      data-testid="copy-group-chip"
      tabIndex={0}
      title={`Possible copying — review. Same code as: ${list}`}
      aria-label={`Copy group of ${size}: ${list}`}
      className={cn(BASE, "outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus", TONE[strong ? "strong" : "flag"], className)}
    >
      <Copy className="size-3" aria-hidden strokeWidth={2.5} />
      Copy group of {size}
    </span>
  );
}
