"use client";

import { Eye } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import type { MockRole } from "./mock-nav";

/** Floating corner control: view the mockup as an admin or as a grader. */
export function RoleToggle({ role, query }: { role: MockRole; query: Record<string, string> }) {
  const pathname = usePathname();
  const href = (r: MockRole) => {
    const params = new URLSearchParams(query);
    params.set("as", r);
    params.delete("confirm");
    return `${pathname}?${params.toString()}`;
  };
  return (
    <div
      role="group"
      aria-label="View mockup as"
      className="fixed bottom-12 left-3 z-50 flex items-center gap-1 rounded-[var(--panel-radius)] border border-rule-strong bg-raised p-1 text-xs shadow-[0_6px_20px_rgb(0_0_0/0.14)]"
    >
      <span className="flex items-center gap-1 px-1.5 text-ink-3">
        <Eye className="size-3.5" aria-hidden /> Mockup as
      </span>
      {(["admin", "grader"] as const).map((r) => (
        <Link
          key={r}
          href={href(r)}
          aria-current={role === r ? "true" : undefined}
          className={cn(
            "rounded-[var(--p-radius-1)] px-2 py-1 font-medium capitalize",
            role === r ? "bg-accent text-on-accent" : "text-ink-2 hover:bg-sunken hover:text-ink",
          )}
        >
          {r}
        </Link>
      ))}
    </div>
  );
}
