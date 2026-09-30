import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

export function EmptyState({ icon: Icon, title, children, action }: { icon: LucideIcon; title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mx-5 my-6 flex max-w-2xl flex-col items-start gap-2 rounded-[var(--panel-radius)] border border-dashed border-rule-strong p-6">
      <Icon className="size-5 text-ink-3" aria-hidden />
      <h2 className="text-base font-semibold">{title}</h2>
      <div className="max-w-[65ch] text-[0.8125rem] text-ink-2">{children}</div>
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}
