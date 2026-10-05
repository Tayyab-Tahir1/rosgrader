import { CircleAlert } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AuthFrame } from "@/components/auth/AuthFrame";
import { PANEL_CLASS } from "@/components/auth/form-state";
import { previewPasswordLink } from "@/lib/auth/password/links";
import { getDb } from "@/lib/db/db";
import { formatDateTime } from "@/lib/format";
import { savePasswordFromLink } from "./actions";
import { PasswordLinkForm } from "./PasswordLinkForm";

export const metadata: Metadata = { title: "Your password" };

const UNUSABLE: Record<"used" | "expired" | "unknown", string> = {
  used: "This link was already used or was replaced by a newer one.",
  expired: "This link has expired.",
  unknown: "We couldn't find this link. Check that you copied the whole link.",
};

export default async function PasswordLinkPage({ params }: PageProps<"/password/[token]">) {
  const { token } = await params;
  const preview = /^[\w-]{20,100}$/.test(token) ? previewPasswordLink(getDb(), token) : ({ status: "unknown" } as const);
  if (preview.status !== "ok") {
    return (
      <AuthFrame>
        <div className={PANEL_CLASS}>
          <CircleAlert className="size-5 text-warn" aria-hidden />
          <h1 className="mt-3 text-xl font-semibold">This link can&apos;t be used</h1>
          <p className="mt-1 text-[0.8125rem] text-ink-2">{UNUSABLE[preview.status]} You can ask for a new one.</p>
          <Link href="/login/forgot" className="mt-4 inline-block text-[0.8125rem] font-medium text-accent hover:underline">
            Get a new link
          </Link>
        </div>
      </AuthFrame>
    );
  }
  const setup = preview.purpose === "setup";
  return (
    <AuthFrame>
      <div className={PANEL_CLASS}>
        <h1 className="text-xl font-semibold tracking-[-0.01em]">{setup ? "Create your password" : "Choose a new password"}</h1>
        <p className="mt-1 mb-4 text-[0.8125rem] text-ink-2">
          {setup ? "ROSGrader now uses your email and a password." : "Your old password stops working."} This signs you out on every
          other device. The link works until {formatDateTime(preview.expiresAt)}.
        </p>
        <PasswordLinkForm
          action={savePasswordFromLink}
          token={token}
          email={preview.email}
          fullName={setup ? preview.fullName : undefined}
          submitLabel={setup ? "Create password and sign in" : "Save new password"}
        />
      </div>
    </AuthFrame>
  );
}
