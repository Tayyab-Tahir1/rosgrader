import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthFrame } from "@/components/auth/AuthFrame";
import { LoginPanel } from "@/components/auth/LoginPanel";
import { DEV_IDENTITIES, devLoginEnabled } from "@/lib/auth/dev-provider";
import { previewInvite } from "@/lib/auth/invites";
import { safeNext } from "@/lib/auth/redirect";
import { getCurrentUser, homeFor } from "@/lib/auth/server";
import { loginMode } from "@/lib/auth/uniid/config";
import { manualLoginEnabled } from "@/lib/auth/uniid/settings";
import { microsoftErrorMessage } from "@/lib/auth/microsoft/messages";
import { signInOptions } from "@/lib/auth/signin-options";
import { getDb } from "@/lib/db/db";
import { InstallHint } from "@/components/pwa/InstallHint";
import { DevLoginForm } from "./DevLoginForm";
import { MicrosoftOnly } from "./MicrosoftOnly";
import { RelayLogin } from "./RelayLogin";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const params = await searchParams;
  const invite = typeof params.invite === "string" ? params.invite : undefined;
  const noJs = params.nojs === "1";
  const next = safeNext(params.next) ?? undefined;
  const user = await getCurrentUser();
  if (user && !invite) redirect(next ?? homeFor(user));
  const db = getDb();
  const preview = invite ? previewInvite(db, invite) : null;
  const devMode = devLoginEnabled();
  const options = signInOptions(db);
  const relay = loginMode() === "relay" && options.password;
  const msError = microsoftErrorMessage(params.ms_error);
  const query = new URLSearchParams({ ...(invite ? { invite } : {}), ...(next ? { next } : {}) }).toString();
  const manualHref = manualLoginEnabled(db) ? `/login/manual${query ? `?${query}` : ""}` : undefined;
  return (
    <AuthFrame>
      {preview?.status === "pending" && (
        <p className="mb-3 rounded-[var(--panel-radius)] border border-accent/40 bg-accent-soft px-3 py-2 text-[0.8125rem]">
          You&apos;re joining as <strong>{preview.role === "admin" ? "an admin" : "a grader"}</strong>, invited by {preview.invitedByName}. Sign in to accept.
        </p>
      )}
      {noJs && (
        <p role="alert" className="mb-3 rounded-[var(--panel-radius)] border border-warn/50 bg-warn-bg px-3 py-2 text-[0.8125rem]">
          Sign-in needs JavaScript and the page hadn&apos;t finished loading. Nothing you typed was used or stored — wait
          for the page to load, then try again.
        </p>
      )}
      {msError && (
        <p role="alert" data-testid="ms-error" className="mb-3 rounded-[var(--panel-radius)] border border-fail/40 bg-fail-bg px-3 py-2 text-[0.8125rem] text-fail">
          {msError}
        </p>
      )}
      {relay ? (
        <RelayLogin invite={invite} next={next} manualHref={manualHref} microsoft={options.microsoft} />
      ) : options.microsoft ? (
        <MicrosoftOnly invite={invite} next={next} manualHref={manualHref} />
      ) : (
        <LoginPanel
          state="credentials"
          disabled
          notice="Uni-ID sign-in is not connected on this server yet. Ask an admin if you expected to sign in here."
        />
      )}
      {devMode && <DevLoginForm identities={DEV_IDENTITIES} invite={invite} next={next} />}
      <InstallHint signedOut={params.signedout === "1"} />
    </AuthFrame>
  );
}
