"use client";

import { LogOut } from "lucide-react";
import { useRef } from "react";
import { logout } from "@/app/logout/actions";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";

/** Menu item that posts the logout server action; submits before the menu unmounts the form. */
export function SignOutItem() {
  const form = useRef<HTMLFormElement>(null);
  return (
    <form ref={form} action={logout}>
      <DropdownMenuItem
        onSelect={(event) => {
          event.preventDefault();
          form.current?.requestSubmit();
        }}
      >
        <LogOut /> Sign out
      </DropdownMenuItem>
    </form>
  );
}
