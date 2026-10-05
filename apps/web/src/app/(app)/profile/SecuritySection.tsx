import { TwoStepCard } from "@/components/auth/TwoStepCard";
import { twoStepAction } from "./actions";
import { PasswordForm } from "./PasswordForm";

/** Profile → Sign-in & security (S33): the sign-in email, the password, and the optional authenticator two-step. */
export function SecuritySection({ email, hasPassword, twoStep }: { email: string; hasPassword: boolean; twoStep: boolean }) {
  return (
    <section id="security" aria-labelledby="security-title" className="grid max-w-2xl scroll-mt-20 gap-5">
      <div>
        <h2 id="security-title" className="text-[0.9375rem] font-semibold">
          Sign-in &amp; security
        </h2>
        <p className="text-xs text-ink-2">
          You sign in with <span className="font-mono">{email}</span> and your password. Changes here are confirmed by email.
        </p>
      </div>
      <PasswordForm hasPassword={hasPassword} email={email} />
      <div className="grid gap-2 border-t border-rule pt-4">
        <h3 className="text-[0.8125rem] font-medium">Two-step with an authenticator app (optional)</h3>
        <TwoStepCard action={twoStepAction} mode="manage" enabled={twoStep} hasPassword={hasPassword} />
      </div>
    </section>
  );
}
