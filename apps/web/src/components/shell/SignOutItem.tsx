"use client";

import { LogOut } from "lucide-react";
import { useState } from "react";
import { logout } from "@/app/logout/actions";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { signOutAndLeave } from "./sign-out";
import { SigningOutCover } from "./SigningOut";

/** Menu item that signs out: covers the app at once, runs the logout action, then leaves with a full page load. */
export function SignOutItem() {
  const [leaving, setLeaving] = useState(false);
  return (
    <>
      <DropdownMenuItem
        disabled={leaving}
        onSelect={(event) => {
          event.preventDefault();
          if (leaving) return;
          setLeaving(true);
          void signOutAndLeave(logout);
        }}
      >
        <LogOut /> Sign out
      </DropdownMenuItem>
      {leaving && <SigningOutCover />}
    </>
  );
}
