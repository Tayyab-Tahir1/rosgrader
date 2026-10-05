"use client";

import { LogOut } from "lucide-react";
import { useState } from "react";
import { useHydrated } from "@/components/auth/use-hydrated";
import { signOutAndLeave } from "@/components/shell/sign-out";
import { Button } from "@/components/ui/button";
import { logout } from "../../logout/actions";

/** Sign out, then come back to this invitation (a failed sign-out still goes to the sign-out page's error). */
export function SignOutToAccept() {
  const [leaving, setLeaving] = useState(false);
  const ready = useHydrated();
  return (
    <Button
      type="button"
      variant="outline"
      className="mt-4 w-full"
      disabled={!ready || leaving}
      onClick={() => {
        setLeaving(true);
        void signOutAndLeave(logout, (url) => (url.startsWith("/login") ? window.location.reload() : window.location.replace(url)));
      }}
    >
      <LogOut aria-hidden /> {leaving ? "Signing out…" : "Sign out"}
    </Button>
  );
}
