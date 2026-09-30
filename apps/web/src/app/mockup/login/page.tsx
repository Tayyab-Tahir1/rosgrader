import type { Metadata } from "next";
import Link from "next/link";
import { AuthFrame } from "@/components/auth/AuthFrame";
import { LoginPanel, type LoginState } from "@/components/auth/LoginPanel";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Mockup · Sign in" };

const STATES: { key: LoginState; label: string }[] = [
  { key: "credentials", label: "Email + password" },
  { key: "mfa-number", label: "Number match" },
  { key: "push-wait", label: "Push approval" },
  { key: "totp", label: "Code" },
];

export default async function MockLoginPage({ searchParams }: PageProps<"/mockup/login">) {
  const { state } = await searchParams;
  const current = STATES.find((s) => s.key === state)?.key ?? "credentials";
  return (
    <AuthFrame>
      <nav aria-label="Sign-in states (mockup)" className="mb-3 flex flex-wrap gap-1 text-xs">
        {STATES.map((s) => (
          <Link
            key={s.key}
            href={`/mockup/login?state=${s.key}`}
            aria-current={s.key === current ? "step" : undefined}
            className={cn(
              "rounded-[var(--p-radius-1)] border px-2 py-1",
              s.key === current ? "border-ink bg-ink text-bg" : "border-rule-strong text-ink-2 hover:bg-sunken",
            )}
          >
            {s.label}
          </Link>
        ))}
      </nav>
      <LoginPanel state={current} number={47} />
      <p className="mt-4 text-center text-xs text-ink-3">
        <Link href="/mockup/queue?as=grader" className="text-accent hover:underline">
          Continue to the mockup as a grader
        </Link>
      </p>
    </AuthFrame>
  );
}
