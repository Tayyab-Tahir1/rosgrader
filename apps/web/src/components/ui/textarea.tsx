import type * as React from "react";
import { cn } from "@/lib/utils";

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "min-h-16 w-full rounded-[var(--control-radius)] border border-rule-strong bg-surface px-3 py-2 text-sm text-ink outline-none placeholder:text-ink-3 focus-visible:border-accent focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-focus/30",
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
