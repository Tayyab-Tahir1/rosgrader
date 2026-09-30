"use client";

import { LogOut } from "lucide-react";
import { logout } from "@/app/logout/actions";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";

export function SignOutItem() {
  return (
    <form action={logout}>
      <DropdownMenuItem asChild>
        <button type="submit" className="w-full">
          <LogOut /> Sign out
        </button>
      </DropdownMenuItem>
    </form>
  );
}
