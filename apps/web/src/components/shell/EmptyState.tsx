import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

export function EmptyState({
  icon: Icon,
  title,
  children,
  action,
  level = 2,
}: {
  icon: LucideIcon;
  title: string;
  children: ReactNode;
  action?: ReactNode;
  level?: 1 | 2;
}) {
  const Heading = level === 1 ? "h1" : "h2";
  return (
    <div className="mx-5 my-6 flex max-w-2xl flex-col items-start gap-2 rounded-[var(--panel-radius)] border border-dashed border-rule-strong p-6">
      <Icon className="size-5 text-ink-3" aria-hidden />
      <Heading className="text-base font-semibold">{title}</Heading>
      <div className="max-w-[65ch] text-[0.8125rem] text-ink-2">{children}</div>
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}
