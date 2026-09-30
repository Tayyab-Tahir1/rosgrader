import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthFrame } from "@/components/auth/AuthFrame";
import { LoginPanel } from "@/components/auth/LoginPanel";
import { DEV_IDENTITIES, devLoginEnabled } from "@/lib/auth/dev-provider";
import { previewInvite } from "@/lib/auth/invites";
import { safeNext } from "@/lib/auth/redirect";
import { getCurrentUser, homeFor } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { DevLoginForm } from "./DevLoginForm";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const params = await searchParams;
  const invite = typeof params.invite === "string" ? params.invite : undefined;
  const next = safeNext(params.next) ?? undefined;
  const user = await getCurrentUser();
  if (user && !invite) redirect(next ?? homeFor(user));
  const preview = invite ? previewInvite(getDb(), invite) : null;
  const devMode = devLoginEnabled();
  return (
    <AuthFrame>
      {preview?.status === "pending" && (
        <p className="mb-3 rounded-[var(--panel-radius)] border border-accent/40 bg-accent-soft px-3 py-2 text-[0.8125rem]">
          You&apos;re joining as <strong>{preview.role === "admin" ? "an admin" : "a grader"}</strong>, invited by {preview.invitedByName}. Sign in to accept.
        </p>
      )}
      <LoginPanel
        state="credentials"
        disabled
        notice="Uni-ID sign-in is not connected on this server yet. Ask an admin if you expected to sign in here."
      />
      {devMode && <DevLoginForm identities={DEV_IDENTITIES} invite={invite} next={next} />}
    </AuthFrame>
  );
}
