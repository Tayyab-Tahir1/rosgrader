import type { Metadata } from "next";
import { AuthFrame } from "@/components/auth/AuthFrame";
import { LogoutButton } from "./LogoutButton";

export const metadata: Metadata = { title: "Sign out" };

export default async function LogoutPage({ searchParams }: PageProps<"/logout">) {
  const failed = (await searchParams).error === "1";
  return (
    <AuthFrame>
      <div className="rounded-[var(--panel-radius)] border border-rule bg-surface p-6">
        <h1 className="text-xl font-semibold">Sign out of ROSGrader?</h1>
        <p className="mt-1 text-[0.8125rem] text-ink-2">Unsaved rubric changes on other tabs will be lost.</p>
        {failed && (
          <p role="alert" className="mt-3 text-[0.8125rem] text-danger">
            We could not sign you out (the server did not answer). Check your connection and try again.
          </p>
        )}
        <LogoutButton />
      </div>
    </AuthFrame>
  );
}
