"use client";

import { LogOut } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { signOutAndLeave } from "@/components/shell/sign-out";
import { Button } from "@/components/ui/button";
import { logout } from "./actions";

const noSubscribe = () => () => undefined;

/** Same sign-out as the user menu: runs the action, then leaves with a full page load (to an error here if it fails). */
export function LogoutButton() {
  const [leaving, setLeaving] = useState(false);
  // disabled until hydrated: before that a click would do nothing
  const hydrated = useSyncExternalStore(noSubscribe, () => true, () => false);
  return (
    <Button
      type="button"
      className="mt-4 w-full"
      disabled={!hydrated || leaving}
      onClick={() => {
        setLeaving(true);
        void signOutAndLeave(logout);
      }}
    >
      <LogOut aria-hidden /> {leaving ? "Signing out…" : "Sign out"}
    </Button>
  );
}
