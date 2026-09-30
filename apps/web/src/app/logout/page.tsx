import { LogOut } from "lucide-react";
import type { Metadata } from "next";
import { AuthFrame } from "@/components/auth/AuthFrame";
import { Button } from "@/components/ui/button";
import { logout } from "./actions";

export const metadata: Metadata = { title: "Sign out" };

export default function LogoutPage() {
  return (
    <AuthFrame>
      <form action={logout} className="rounded-[var(--panel-radius)] border border-rule bg-surface p-6">
        <h1 className="text-xl font-semibold">Sign out of ROSGrader?</h1>
        <p className="mt-1 text-[0.8125rem] text-ink-2">Unsaved rubric changes on other tabs will be lost.</p>
        <Button type="submit" className="mt-4 w-full">
          <LogOut aria-hidden /> Sign out
        </Button>
      </form>
    </AuthFrame>
  );
}
