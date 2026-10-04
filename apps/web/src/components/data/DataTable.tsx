import type * as React from "react";
import { cn } from "@/lib/utils";

/** Dense, grid-aligned table primitives used across admin and queue screens. */
export function Table({ className, ...props }: React.ComponentProps<"table">) {
  // relative: absolutely positioned descendants (sr-only labels) stay inside the scroll box instead of widening the page
  return (
    <div className="relative w-full overflow-x-auto">
      <table className={cn("w-full border-collapse text-[0.8125rem] tabular-nums", className)} {...props} />
    </div>
  );
}

export function Th({ className, ...props }: React.ComponentProps<"th">) {
  return (
    <th
      scope="col"
      className={cn(
        "h-8 border-b border-rule bg-sunken px-3 text-left text-xs font-medium whitespace-nowrap text-ink-2 first:pl-5 last:pr-5",
        className,
      )}
      {...props}
    />
  );
}

export function Td({ className, ...props }: React.ComponentProps<"td">) {
  return <td className={cn("h-[var(--row-h)] border-b border-rule px-3 align-middle first:pl-5 last:pr-5", className)} {...props} />;
}

export function Tr({ className, ...props }: React.ComponentProps<"tr">) {
  return <tr className={cn("transition-colors hover:bg-sunken/60", className)} {...props} />;
}
