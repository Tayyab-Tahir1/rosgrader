import { cn } from "@/lib/utils";

/**
 * ROSGrader mark: a wheel with a check inside, and a dashed odometry arc ending at the
 * robot's current pose (the dot). Wheel/arc use currentColor; the check and pose use the accent.
 */
export function LogoMark({ className, title }: { className?: string; title?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      className={cn("size-6 shrink-0", className)}
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
      fill="none"
    >
      <path
        d="M4.74 22.5 A13 13 0 1 1 28.8 18.26"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeDasharray="0.1 3.1"
        opacity="0.55"
      />
      <circle cx="16" cy="16" r="8.25" stroke="currentColor" strokeWidth="2.2" />
      <path d="M12.2 16.3 15 19.1 20.1 13.6" stroke="var(--accent)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="28.8" cy="18.26" r="2.1" fill="var(--accent)" />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2 text-ink", className)}>
      <LogoMark />
      <span className="text-[0.9375rem] font-semibold tracking-[-0.01em]">
        ROS<span className="font-normal text-ink-2">Grader</span>
      </span>
    </span>
  );
}
