"use client";

import { Info, UserRound } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TextSizeMenuItems } from "@/components/theme/TextSizeControl";
import { RoleBadge } from "./RoleBadge";

export interface ShellUser {
  name: string;
  email: string;
  role: "admin" | "grader";
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join("");
}

export function UserMenu({ user, profileHref, aboutHref, signOut }: { user: ShellUser; profileHref: string; aboutHref: string; signOut: ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className="flex h-9 items-center gap-2 rounded-[var(--control-radius)] px-1.5 text-left outline-none hover:bg-sunken focus-visible:outline-2 focus-visible:outline-focus"
        aria-label={`Account menu for ${user.name}, ${user.role === "admin" ? "Admin" : "Grader"}`}
      >
        <span aria-hidden className="flex size-7 items-center justify-center rounded-full bg-ink text-[0.6875rem] font-semibold text-bg">
          {initials(user.name)}
        </span>
        <span className="hidden flex-col leading-tight lg:flex">
          <span className="text-[0.8125rem] font-medium">{user.name}</span>
        </span>
        {/* below sm the badge moves into the menu, so the bar fits 320 px at Large text */}
        <RoleBadge role={user.role} className="hidden sm:inline-flex" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel>
          <span className="block font-medium">{user.name}</span>
          <span className="block truncate text-xs font-normal text-ink-3">{user.email}</span>
          <RoleBadge role={user.role} className="mt-1 sm:hidden" />
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href={profileHref}>
            <UserRound /> Profile
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href={aboutHref}>
            <Info /> About ROSGrader
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <TextSizeMenuItems />
        <DropdownMenuSeparator />
        {signOut}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
