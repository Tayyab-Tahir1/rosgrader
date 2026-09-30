import { ArrowRight, CircleAlert } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AuthFrame } from "@/components/auth/AuthFrame";
import { RoleBadge } from "@/components/shell/RoleBadge";
import { Button } from "@/components/ui/button";
import { previewInvite } from "@/lib/auth/invites";
import { getDb } from "@/lib/db/db";

export const metadata: Metadata = { title: "Invitation" };

const UNUSABLE: Record<string, string> = {
  used: "This invitation has already been used. Each link works once.",
  expired: "This invitation has expired. Ask the admin who invited you for a new link.",
  revoked: "This invitation was withdrawn. Ask an admin for a new link.",
};

export default async function InvitePage({ params }: PageProps<"/invite/[token]">) {
  const { token } = await params;
  const preview = /^[\w-]{20,100}$/.test(token) ? previewInvite(getDb(), token) : null;
  if (!preview || preview.status !== "pending") {
    return (
      <AuthFrame>
        <div className="rounded-[var(--panel-radius)] border border-rule bg-surface p-6">
          <CircleAlert className="size-5 text-warn" aria-hidden />
          <h1 className="mt-3 text-xl font-semibold">This link can&apos;t be used</h1>
          <p className="mt-1 text-[0.8125rem] text-ink-2">
            {preview ? UNUSABLE[preview.status] : "We couldn't find this invitation. Check that you copied the whole link."}
          </p>
        </div>
      </AuthFrame>
    );
  }
  const loginHref = `/login?invite=${encodeURIComponent(token)}`;
  return (
    <AuthFrame>
      <div className="rounded-[var(--panel-radius)] border border-rule bg-surface p-6">
        <p className="text-[0.8125rem] text-ink-2">{preview.invitedByName} invited you to ROSGrader as</p>
        <div className="mt-2 flex items-center gap-2">
          <RoleBadge role={preview.role} className="h-6 text-xs" />
          <h1 className="text-xl font-semibold">{preview.role === "admin" ? "Admin" : "Grader"}</h1>
        </div>
        <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 border-t border-rule pt-4 text-[0.8125rem]">
          <dt className="text-ink-3">Valid until</dt>
          <dd className="tabular-nums">{preview.expiresAt.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}</dd>
          {preview.boundEmail && (
            <>
              <dt className="text-ink-3">For</dt>
              <dd className="font-mono text-xs leading-5">{preview.boundEmail}</dd>
            </>
          )}
        </dl>
        <p className="mt-4 text-[0.8125rem] text-ink-2">
          Sign in with your TalTech Uni-ID to accept. {preview.boundEmail ? "Use the address above." : ""}
        </p>
        <Button asChild className="mt-4 w-full">
          <Link href={loginHref}>
            Continue to sign in <ArrowRight aria-hidden />
          </Link>
        </Button>
      </div>
    </AuthFrame>
  );
}
