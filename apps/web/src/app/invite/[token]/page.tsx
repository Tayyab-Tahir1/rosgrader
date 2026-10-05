import { CircleAlert } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AuthFrame } from "@/components/auth/AuthFrame";
import { PANEL_CLASS } from "@/components/auth/form-state";
import { RoleBadge } from "@/components/shell/RoleBadge";
import { previewInvite } from "@/lib/auth/invites";
import { getCurrentUser } from "@/lib/auth/server";
import { taltechSignInEnabled } from "@/lib/auth/taltech";
import { getDb } from "@/lib/db/db";
import { formatDateTime } from "@/lib/format";
import { acceptInviteAction } from "./actions";
import { REFUSED } from "./messages";
import { AcceptInviteForm } from "./AcceptInviteForm";
import { SignOutToAccept } from "./SignOutToAccept";

export const metadata: Metadata = { title: "Invitation" };

function Unusable({ text }: { text: string }) {
  return (
    <AuthFrame>
      <div className={PANEL_CLASS}>
        <CircleAlert className="size-5 text-warn" aria-hidden />
        <h1 className="mt-3 text-xl font-semibold">This link can&apos;t be used</h1>
        <p className="mt-1 text-[0.8125rem] text-ink-2">{text}</p>
      </div>
    </AuthFrame>
  );
}

export default async function InvitePage({ params }: PageProps<"/invite/[token]">) {
  const { token } = await params;
  const preview = /^[\w-]{20,100}$/.test(token) ? previewInvite(getDb(), token) : null;
  if (!preview) return <Unusable text={REFUSED.unknown} />;
  if (preview.status !== "pending") return <Unusable text={REFUSED[preview.status]} />;
  if (!preview.boundEmail) return <Unusable text={REFUSED.no_email} />;
  const user = await getCurrentUser();
  return (
    <AuthFrame>
      <div className={PANEL_CLASS}>
        <p className="text-[0.8125rem] text-ink-2">{preview.invitedByName} invited you to ROSGrader as</p>
        <div className="mt-2 flex items-center gap-2">
          <RoleBadge role={preview.role} className="h-6 text-xs" />
          <h1 className="text-xl font-semibold">{preview.role === "admin" ? "Admin" : "Grader"}</h1>
        </div>
        <p className="mt-2 text-xs text-ink-3">Valid until {formatDateTime(preview.expiresAt)}</p>
        <div className="mt-4 border-t border-rule pt-4">
          {user ? (
            <div role="status" data-testid="invite-signed-in">
              <p className="text-[0.8125rem]">
                You&apos;re signed in as <span className="font-mono text-xs">{user.email}</span>. Sign out first to accept this invitation.
              </p>
              <SignOutToAccept />
            </div>
          ) : (
            <>
              <p className="mb-4 text-[0.8125rem] text-ink-2">Choose your password to create your account. You&apos;ll sign in with your email and this password.</p>
              <AcceptInviteForm action={acceptInviteAction} token={token} email={preview.boundEmail} suggestedName={preview.suggestedName} />
            </>
          )}
        </div>
        {taltechSignInEnabled() && !user && (
          <Link href={`/login?invite=${encodeURIComponent(token)}`} className="mt-4 inline-block text-[0.8125rem] font-medium text-accent hover:underline">
            Continue to sign in with TalTech (emergency)
          </Link>
        )}
      </div>
    </AuthFrame>
  );
}
