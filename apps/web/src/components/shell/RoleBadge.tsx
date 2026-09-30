import { ShieldCheck, UserRound } from "lucide-react";
import { cn } from "@/lib/utils";

export function RoleBadge({ role, className }: { role: "admin" | "grader"; className?: string }) {
  const Icon = role === "admin" ? ShieldCheck : UserRound;
  return (
    <span
      data-role={role}
      className={cn(
        "inline-flex h-5 items-center gap-1 rounded-[var(--chip-radius)] border px-1.5 text-[0.6875rem] font-medium",
        role === "admin" ? "border-accent/40 bg-accent-soft text-accent" : "border-rule-strong bg-sunken text-ink-2",
        className,
      )}
    >
      <Icon className="size-3" aria-hidden />
      {role === "admin" ? "Admin" : "Grader"}
    </span>
  );
}
