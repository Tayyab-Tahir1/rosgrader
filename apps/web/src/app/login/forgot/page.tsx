import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthFrame } from "@/components/auth/AuthFrame";
import { PANEL_CLASS } from "@/components/auth/form-state";
import { getCurrentUser } from "@/lib/auth/server";
import { forgotPassword } from "./actions";
import { ForgotForm } from "./ForgotForm";

export const metadata: Metadata = { title: "Forgot password" };

export default async function ForgotPasswordPage() {
  if (await getCurrentUser()) redirect("/profile#security");
  return (
    <AuthFrame>
      <div className={PANEL_CLASS}>
        <h1 className="text-xl font-semibold tracking-[-0.01em]">Forgot your password?</h1>
        <p className="mt-1 mb-4 text-[0.8125rem] text-ink-2">
          Type the email of your ROSGrader account. We&apos;ll email you a link to choose a new password. Never set one? This
          link creates it.
        </p>
        <ForgotForm action={forgotPassword} />
        <Link href="/login" className="mt-4 inline-block text-[0.8125rem] font-medium text-accent hover:underline">
          Back to sign in
        </Link>
      </div>
    </AuthFrame>
  );
}
