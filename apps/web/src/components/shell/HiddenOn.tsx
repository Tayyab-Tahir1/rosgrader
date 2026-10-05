"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

/** Renders `children` everywhere except on `path` (for layout-wide notices a page already shows in its own way). */
export function HiddenOn({ path, children }: { path: string; children: ReactNode }) {
  return usePathname() === path ? null : children;
}
