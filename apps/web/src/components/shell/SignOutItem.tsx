"use client";

import { LogOut } from "lucide-react";
import { logout } from "@/app/logout/actions";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { signOutAndLeave } from "./sign-out";

/** Menu item that signs out: covers the app at once, runs the logout action, then leaves with a full page load. */
export function SignOutItem() {
  return (
    <DropdownMenuItem
      onSelect={(event) => {
        event.preventDefault();
        void signOutAndLeave(logout);
      }}
    >
      <LogOut /> Sign out
    </DropdownMenuItem>
  );
}
