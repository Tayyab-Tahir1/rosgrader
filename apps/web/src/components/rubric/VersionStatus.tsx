import { CircleCheck, Lock, PencilLine } from "lucide-react";
import type { RubricStatus } from "@/lib/rubrics/model";
import { cn } from "@/lib/utils";

const META: Record<RubricStatus, { label: string; icon: typeof Lock; className: string; title: string }> = {
  draft: { label: "Draft", icon: PencilLine, className: "bg-in-progress-bg text-in-progress", title: "Editable; not yet usable for grading" },
  published: { label: "Published", icon: CircleCheck, className: "bg-pass-bg text-pass", title: "Content frozen; can be assigned to a task" },
  frozen: { label: "Frozen", icon: Lock, className: "bg-graded-bg text-graded", title: "Grades use this version; it can never change" },
};

/** Draft / Published / Frozen chip — icon + text, never colour alone. */
export function VersionStatus({ status, version, className }: { status: RubricStatus; version?: number; className?: string }) {
  const m = META[status];
  const Icon = m.icon;
  return (
    <span title={m.title} className={cn("inline-flex h-[var(--chip-h)] items-center gap-1 rounded-[var(--chip-radius)] px-1.5 text-xs font-medium whitespace-nowrap", m.className, className)}>
      <Icon className="size-3.5" aria-hidden />
      {version !== undefined && <span className="font-mono">v{version}</span>}
      {m.label}
    </span>
  );
}
