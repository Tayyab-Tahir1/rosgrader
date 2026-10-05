import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { AuthFrame } from "@/components/auth/AuthFrame";
import { OK_CLASS } from "@/components/auth/form-state";
import { LoginPanel } from "@/components/auth/LoginPanel";
import { PasswordLogin } from "@/components/auth/PasswordLogin";
import { DEV_IDENTITIES, devLoginEnabled } from "@/lib/auth/dev-provider";
import { openStep, stepCookieName } from "@/lib/auth/password/step-cookie";
import { safeNext } from "@/lib/auth/redirect";
import { getCurrentUser, homeFor } from "@/lib/auth/server";
import { taltechSignInEnabled } from "@/lib/auth/taltech";
import { loginMode } from "@/lib/auth/uniid/config";
import { manualLoginEnabled } from "@/lib/auth/uniid/settings";
import { microsoftErrorMessage } from "@/lib/auth/microsoft/messages";
import { signInOptions } from "@/lib/auth/signin-options";
import { getDb } from "@/lib/db/db";
import { InstallHint } from "@/components/pwa/InstallHint";
import { passwordSignIn, restartSignIn, submitTwoStepCode } from "./actions";
import { DevLoginForm } from "./DevLoginForm";
import { MicrosoftOnly } from "./MicrosoftOnly";
import { RelayLogin } from "./RelayLogin";

export const metadata: Metadata = { title: "Sign in" };

/** The old TalTech Uni-ID sign-in, only while the operator's emergency flag is on (ROSGRADER_TALTECH_SIGNIN=1). */
function TalTechSignIn({ invite, next }: { invite?: string; next?: string }) {
  const db = getDb();
  const options = signInOptions(db);
  const relay = loginMode() === "relay" && options.password;
  const query = new URLSearchParams({ ...(invite ? { invite } : {}), ...(next ? { next } : {}) }).toString();
  const manualHref = manualLoginEnabled(db) ? `/login/manual${query ? `?${query}` : ""}` : undefined;
  return (
    <section aria-labelledby="taltech-signin-title" className="mt-6 border-t border-rule pt-5">
      <h2 id="taltech-signin-title" className="mb-3 text-sm font-semibold">
        TalTech sign-in (emergency)
      </h2>
      {relay ? (
        <RelayLogin invite={invite} next={next} manualHref={manualHref} microsoft={options.microsoft} />
      ) : options.microsoft ? (
        <MicrosoftOnly invite={invite} next={next} manualHref={manualHref} />
      ) : (
        <LoginPanel state="credentials" disabled notice="Uni-ID sign-in is not connected on this server." />
      )}
    </section>
  );
}

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const params = await searchParams;
  const invite = typeof params.invite === "string" && /^[\w-]{20,100}$/.test(params.invite) ? params.invite : undefined;
  const noJs = params.nojs === "1";
  const next = safeNext(params.next) ?? undefined;
  const user = await getCurrentUser();
  if (user && !invite) redirect(next ?? homeFor(user));
  const taltech = taltechSignInEnabled();
  const msError = taltech ? microsoftErrorMessage(params.ms_error) : null;
  // a reload in the middle of the two-step: carry on with the code
  const pendingCode = openStep((await cookies()).get(stepCookieName())?.value) !== null;
  return (
    <AuthFrame>
      {params.reset === "1" && (
        <p role="status" className={`mb-3 ${OK_CLASS}`}>
          Password changed — sign in with your new password.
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
      <PasswordLogin signIn={passwordSignIn} submitCode={submitTwoStepCode} restart={restartSignIn} next={next} initialStep={pendingCode ? "code" : "password"} />
      {taltech && <TalTechSignIn invite={invite} next={next} />}
      {devLoginEnabled() && <DevLoginForm identities={DEV_IDENTITIES} invite={invite} next={next} />}
      <InstallHint signedOut={params.signedout === "1"} />
    </AuthFrame>
  );
}
