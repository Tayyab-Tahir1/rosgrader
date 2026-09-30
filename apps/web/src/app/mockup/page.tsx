import type { Metadata } from "next";
import Link from "next/link";
import { Logo } from "@/components/brand/Logo";
import { MakerCredit } from "@/components/brand/MakerCredit";

export const metadata: Metadata = { title: "Mockup" };

const SCREENS = [
  { href: "/mockup/login", title: "Sign in", body: "Uni-ID email and password, then the Authenticator number-match and push states." },
  { href: "/mockup/queue?as=grader", title: "Grader queue", body: "A grader's students for Task 2 with auto-check meters, late and extension flags." },
  { href: "/mockup/review?as=grader&confirm=1", title: "Review workspace", body: "Files, code, screenshots and build log beside the check report and the pre-filled rubric." },
  { href: "/mockup/overview?as=admin", title: "Course overview", body: "Students × tasks matrix, task progress and grader workload." },
  { href: "/mockup/users?as=admin", title: "Users & invites", body: "Role-first invite flow, one-time links, revocation." },
];

export default function MockupIndex() {
  return (
    <main id="main" className="mx-auto max-w-3xl px-5 py-12">
      <Logo />
      <h1 className="mt-8 text-2xl font-semibold tracking-[-0.015em]">Clickable mockup</h1>
      <p className="mt-1 text-ink-2">Static synthetic data. Use the corner switch on each screen to view it as an admin or a grader.</p>
      <ul className="mt-6 divide-y divide-rule border-y border-rule">
        {SCREENS.map((s) => (
          <li key={s.href}>
            <Link href={s.href} className="grid gap-0.5 py-3 hover:bg-sunken/60 sm:grid-cols-[12rem_1fr] sm:gap-4">
              <span className="font-medium text-accent">{s.title}</span>
              <span className="text-[0.8125rem] text-ink-2">{s.body}</span>
            </Link>
          </li>
        ))}
      </ul>
      <MakerCredit className="mt-8" />
    </main>
  );
}
