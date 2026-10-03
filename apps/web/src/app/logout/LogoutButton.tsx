"use client";

import { LogOut } from "lucide-react";
import { useState } from "react";
import { signOutAndLeave } from "@/components/shell/sign-out";
import { Button } from "@/components/ui/button";
import { logout } from "./actions";

/** Same sign-out as the user menu: runs the action, then leaves with a full page load (to an error here if it fails). */
export function LogoutButton() {
  const [leaving, setLeaving] = useState(false);
  return (
    <Button
      type="button"
      className="mt-4 w-full"
      disabled={leaving}
      onClick={() => {
        setLeaving(true);
        void signOutAndLeave(logout);
      }}
    >
      <LogOut aria-hidden /> {leaving ? "Signing out…" : "Sign out"}
    </Button>
  );
}
