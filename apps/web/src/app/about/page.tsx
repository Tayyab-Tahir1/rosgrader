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

const DEMOS = [
  { name: "admin", title: "As an admin", summary: "Moodle, the grading sheet, the Excel import, students, invites, distribution, review, publishing (dry run), storage, text size." },
  { name: "grader", title: "As a grader", summary: "Joining by invite, your queue, files and checks, copy evidence, the sheet with AI suggestions, submitting and resubmitting." },
];

/** "How to use ROSGrader": the two demo videos (synthetic course, safe mode), with their step chapters. */
function HowTo() {
  return (
    <section aria-labelledby="howto-title" className="mt-12" data-testid="about-howto">
      <h2 id="howto-title" className="text-lg font-semibold tracking-[-0.01em]">
        How to use ROSGrader
      </h2>
      <p className="mt-1 max-w-[65ch] text-[0.8125rem] text-ink-2">
        Two short walk-throughs on a made-up course — every name, code and email in them is invented, and the app is in safe mode, so nothing is sent anywhere.
      </p>
      <div className="mt-5 grid gap-6">
        {DEMOS.map((d) => (
          <figure key={d.name} className="grid gap-2" data-testid={`demo-${d.name}`}>
            <video
              controls
              preload="none"
              poster={`/demo/${d.name}.jpg`}
              width={1440}
              height={900}
              aria-labelledby={`demo-${d.name}-title`}
              aria-describedby={`demo-${d.name}-summary`}
              className="aspect-[16/10] h-auto w-full rounded-[var(--panel-radius)] border border-rule bg-sunken">
              <source src={`/demo/${d.name}.mp4`} type="video/mp4" />
              <track kind="chapters" src={`/demo/${d.name}.vtt`} srcLang="en" label="Steps" default />
              <a href={`/demo/${d.name}.mp4`}>Download the video (MP4)</a>
            </video>
            <figcaption className="text-[0.8125rem]">
              <span id={`demo-${d.name}-title`} className="font-medium">
                {d.title}
              </span>{" "}
              <span id={`demo-${d.name}-summary`} className="text-ink-2">
                — {d.summary} The captions are in the picture; the steps are listed as chapters.
              </span>{" "}
              <a href={`/demo/${d.name}.mp4`} className="text-accent hover:underline" download>
                Download
              </a>
            </figcaption>
          </figure>
        ))}
      </div>
    </section>
  );
}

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
        <HowTo />
        <MakerCredit className="mt-8 text-sm" />
      </main>
    </div>
  );
}
