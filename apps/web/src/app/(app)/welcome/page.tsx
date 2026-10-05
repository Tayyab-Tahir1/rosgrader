import { ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { TwoStepCard } from "@/components/auth/TwoStepCard";
import { PageHeader } from "@/components/shell/AppShell";
import { hasPassword } from "@/lib/auth/password/accounts";
import { homeFor, requireUser } from "@/lib/auth/server";
import { twoStepEnabled } from "@/lib/auth/totp/store";
import { getDb } from "@/lib/db/db";
import { twoStepAction } from "../profile/actions";

export const metadata: Metadata = { title: "Welcome" };

/** Right after a password was created (invite or set-up link): the optional authenticator offer, once. */
export default async function WelcomePage() {
  const user = await requireUser();
  const db = getDb();
  if (!hasPassword(db, user.id) || twoStepEnabled(db, user.id)) redirect(homeFor(user));
  return (
    <>
      <PageHeader title={`Welcome, ${user.fullName}`} description="Your password is set. You sign in with your email and that password." />
      <div className="px-5 py-6">
        <section aria-labelledby="welcome-twostep" className="grid max-w-2xl gap-4 rounded-[var(--panel-radius)] border border-rule bg-surface p-6">
          <div className="flex items-start gap-3">
            <ShieldCheck className="mt-0.5 size-5 shrink-0 text-accent" aria-hidden />
            <div>
              <h2 id="welcome-twostep" className="text-[0.9375rem] font-semibold">
                Protect your account with an authenticator app (optional)
              </h2>
              <p className="mt-1 text-[0.8125rem] text-ink-2">
                Then each sign-in also asks for a code from your phone. You can set it up later in Profile → Sign-in &amp; security.
              </p>
            </div>
          </div>
          <TwoStepCard action={twoStepAction} mode="offer" enabled={false} hasPassword doneHref={homeFor(user)} />
        </section>
      </div>
    </>
  );
}
