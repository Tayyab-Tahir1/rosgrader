import {
  CalendarPlus,
  Check,
  CircleCheckBig,
  CircleDashed,
  CircleDot,
  Clock,
  type LucideIcon,
  Hand,
  TriangleAlert,
  Upload,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";

export const STATUSES = [
  "pass",
  "fail",
  "warn",
  "needs-human",
  "late",
  "extension",
  "submitted",
  "missing",
  "graded",
  "in-progress",
] as const;
export type Status = (typeof STATUSES)[number];

const META: Record<Status, { label: string; icon: LucideIcon; className: string }> = {
  pass: { label: "Pass", icon: Check, className: "bg-pass-bg text-pass" },
  fail: { label: "Fail", icon: X, className: "bg-fail-bg text-fail" },
  warn: { label: "Check", icon: TriangleAlert, className: "bg-warn-bg text-warn" },
  "needs-human": { label: "Needs you", icon: Hand, className: "bg-needs-human-bg text-needs-human" },
  late: { label: "Late", icon: Clock, className: "bg-late-bg text-late" },
  extension: { label: "Extension", icon: CalendarPlus, className: "bg-extension-bg text-extension" },
  submitted: { label: "Submitted", icon: Upload, className: "bg-submitted-bg text-submitted" },
  missing: { label: "Missing", icon: CircleDashed, className: "bg-missing-bg text-missing border-dashed" },
  graded: { label: "Graded", icon: CircleCheckBig, className: "bg-graded-bg text-graded" },
  "in-progress": { label: "In progress", icon: CircleDot, className: "bg-in-progress-bg text-in-progress" },
};

export function statusLabel(status: Status): string {
  return META[status].label;
}

export function StatusChip({
  status,
  label,
  className,
  iconOnly = false,
}: {
  status: Status;
  label?: string;
  className?: string;
  iconOnly?: boolean;
}) {
  const meta = META[status];
  const Icon = meta.icon;
  const text = label ?? meta.label;
  return (
    <span
      data-status={status}
      title={iconOnly ? text : undefined}
      className={cn(
        "inline-flex h-[var(--chip-h)] shrink-0 items-center gap-1 rounded-[var(--chip-radius)] border border-current/20 px-1.5 text-xs font-medium whitespace-nowrap",
        iconOnly && "w-[var(--chip-h)] justify-center px-0",
        meta.className,
        className,
      )}
    >
      <Icon className="size-3" aria-hidden strokeWidth={2.5} />
      {iconOnly ? <span className="sr-only">{text}</span> : text}
    </span>
  );
}
