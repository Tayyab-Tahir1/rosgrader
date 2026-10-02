import type { Metadata } from "next";
import Link from "next/link";
import { Logo } from "@/components/brand/Logo";
import { MakerCredit } from "@/components/brand/MakerCredit";
import { ThemeToggle } from "@/components/theme/ThemeToggle";
import { appVersion, formatVersion } from "@/lib/version";

export const metadata: Metadata = { title: "About" };

const FACTS: [string, string][] = [
  ["Course", "IAS0220 Robot Guidance and Software, TalTech"],
  ["What it does", "Pulls submissions from Moodle, checks each ROS 2 package, pre-fills the task's rubric and records who graded what."],
  ["Who can use it", "Invited graders and admins only. Everyone else who signs in is turned away."],
  ["Your data", "Stored on the course server. Secrets and tokens are encrypted; submissions are purged after the course ends."],
];

export default function AboutPage() {
  const facts: [string, string][] = [...FACTS, ["Version", formatVersion(appVersion(), { withSha: true })]];
  return (
    <div className="min-h-dvh bg-bg">
      <header className="flex h-[var(--bar-h)] items-center justify-between border-b border-rule bg-surface px-4">
        <Link href="/" aria-label="ROSGrader home">
          <Logo />
        </Link>
        <ThemeToggle />
      </header>
      <main id="main" className="mx-auto max-w-2xl px-5 py-12">
        <h1 className="text-2xl font-semibold tracking-[-0.015em]">About ROSGrader</h1>
        <p className="mt-2 max-w-[65ch] text-ink-2">
          One place to grade IAS0220: open a student, see what&apos;s wrong, confirm, save.
        </p>
        <dl className="mt-8 divide-y divide-rule border-y border-rule">
          {facts.map(([term, text]) => (
            <div key={term} className="grid gap-1 py-3 sm:grid-cols-[10rem_1fr] sm:gap-4">
              <dt className="text-[0.8125rem] font-medium text-ink-2">{term}</dt>
              <dd className="text-[0.8125rem]" data-testid={term === "Version" ? "about-version" : undefined}>{text}</dd>
            </div>
          ))}
        </dl>
        <MakerCredit className="mt-8 text-sm" />
      </main>
    </div>
  );
}
