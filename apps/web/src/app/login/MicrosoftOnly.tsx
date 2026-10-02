import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import { MicrosoftButton } from "./MicrosoftButton";

/** Password sign-in turned off (Admin → Settings → Sign-in options): Microsoft's own page is the only way in. */
export function MicrosoftOnly({ invite, next, manualHref }: { invite?: string; next?: string; manualHref?: string }) {
  return (
    <div className="rounded-[var(--panel-radius)] border border-rule bg-surface p-6">
      <div className="mb-5 flex items-center gap-2 text-[0.8125rem] text-ink-2">
        <ShieldCheck className="size-4 text-accent" aria-hidden />
        TalTech account
      </div>
      <h1 className="text-xl font-semibold tracking-[-0.01em]">Sign in</h1>
      <p className="mt-1 mb-4 text-[0.8125rem] text-ink-2">
        Continue on Microsoft&apos;s page with your TalTech account. Passkeys, Face ID and Authenticator all work there, and ROSGrader never sees your password.
      </p>
      <MicrosoftButton invite={invite} next={next} primary />
      {manualHref && (
        <p className="mt-4 border-t border-rule pt-4 text-[0.8125rem] text-ink-2">
          Trouble signing in?{" "}
          <Link href={manualHref} className="font-medium text-accent hover:underline">
            Sign in with a Moodle token link instead
          </Link>
          .
        </p>
      )}
    </div>
  );
}
