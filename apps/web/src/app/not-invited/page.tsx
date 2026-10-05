import { ShieldX } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AuthFrame } from "@/components/auth/AuthFrame";
import { REFUSAL_REASONS, type RefusalReason } from "@/lib/auth/types";

export const metadata: Metadata = { title: "No access" };

const COPY: Record<RefusalReason, { title: string; body: string }> = {
  not_invited: {
    title: "You're signed in, but not invited",
    body: "ROSGrader is only for the course's graders and admins. If you should have access, ask an admin to send you an invitation link.",
  },
  invite_expired: { title: "Your invitation has expired", body: "Ask the admin who invited you to send a new link." },
  invite_used: { title: "This invitation was already used", body: "Each invitation link works once. Ask an admin for a new one." },
  invite_revoked: { title: "This invitation was withdrawn", body: "Ask an admin for a new invitation link." },
  email_mismatch: {
    title: "This invitation is for a different account",
    body: "The link was issued for another email address. Sign in with that account, or ask an admin for a link for yours.",
  },
  deactivated: { title: "Your access has been turned off", body: "An admin deactivated your account. Contact an admin if this is unexpected." },
  identity_mismatch: {
    title: "This sign-in doesn't match your ROSGrader account",
    body: "Your ROSGrader account is linked to a different Moodle account than the one you just signed in with. Ask an admin to check your account.",
  },
};

export default async function NotInvitedPage({ searchParams }: PageProps<"/not-invited">) {
  const { reason } = await searchParams;
  const key = REFUSAL_REASONS.find((r) => r === reason) ?? "not_invited";
  const copy = COPY[key];
  return (
    <AuthFrame>
      <div className="rounded-[var(--panel-radius)] border border-rule bg-surface p-6" data-reason={key}>
        <ShieldX className="size-5 text-fail" aria-hidden />
        <h1 className="mt-3 text-xl font-semibold">{copy.title}</h1>
        <p className="mt-1 text-[0.8125rem] text-ink-2">{copy.body}</p>
        <p className="mt-4 text-[0.8125rem] text-ink-3">Nothing about you was stored beyond a note in the access log.</p>
        <Link href="/login" className="mt-4 inline-block text-[0.8125rem] font-medium text-accent hover:underline">
          Back to sign in
        </Link>
      </div>
    </AuthFrame>
  );
}
