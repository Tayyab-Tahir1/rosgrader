import type * as React from "react";
import { cn } from "@/lib/utils";

function Kbd({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      className={cn(
        "inline-flex h-5 min-w-5 items-center justify-center rounded-[var(--p-radius-1)] border border-rule-strong border-b-2 bg-surface px-1 font-mono text-[0.6875rem] text-ink-2",
        className,
      )}
      {...props}
    />
  );
}

export { Kbd };
