import type { ReactNode } from "react";
import { LogoMark } from "@/components/brand/Logo";
import { MakerCredit } from "@/components/brand/MakerCredit";
import { ThemeToggle } from "@/components/theme/ThemeToggle";

/** Split layout for sign-in, invite and refusal pages: graph-paper brand panel + content column. */
export function AuthFrame({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="grid min-h-dvh bg-bg lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <section
        aria-label="About ROSGrader"
        className="relative hidden h-dvh flex-col justify-between overflow-hidden border-r border-rule bg-surface p-10 lg:sticky lg:top-0 lg:flex"
        style={{
          backgroundImage:
            "linear-gradient(color-mix(in srgb, var(--rule) 55%, transparent) 1px, transparent 1px), linear-gradient(90deg, color-mix(in srgb, var(--rule) 55%, transparent) 1px, transparent 1px)",
          backgroundSize: "24px 24px",
          backgroundPosition: "-1px -1px",
        }}
      >
        <div className="flex items-center gap-2.5">
          <LogoMark className="size-8" />
          <span className="text-lg font-semibold tracking-[-0.01em]">
            ROS<span className="font-normal text-ink-2">Grader</span>
          </span>
        </div>
        <div className="max-w-md border border-rule bg-surface p-6">
          <p className="text-[2rem] leading-[1.15] font-semibold tracking-[-0.02em] text-balance">
            Open a student, see what&apos;s wrong, confirm, save.
          </p>
          <p className="mt-3 text-sm text-ink-2">
            Grading hub for IAS0220 Robot Guidance and Software. Automatic checks on every ROS 2 package, a pre-filled
            rubric, and a record of who graded what.
          </p>
          {aside}
        </div>
        <MakerCredit className="self-start border border-rule bg-surface py-0.5 pr-1 pl-2" />
      </section>
      <div className="flex min-h-dvh flex-col">
        <div className="flex items-center justify-between p-4 lg:justify-end">
          <span className="flex items-center gap-2 lg:hidden">
            <LogoMark />
            <span className="font-semibold">
              ROS<span className="font-normal text-ink-2">Grader</span>
            </span>
          </span>
          <ThemeToggle />
        </div>
        <main id="main" className="flex flex-1 items-start justify-center px-4 pt-[8vh] pb-10">
          <div className="w-full max-w-[25rem]">{children}</div>
        </main>
        <div className="p-4 lg:hidden">
          <MakerCredit />
        </div>
      </div>
    </div>
  );
}
