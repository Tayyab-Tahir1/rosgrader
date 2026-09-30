import { Mail } from "lucide-react";
import { cn } from "@/lib/utils";
import { GitHubMark } from "./GitHubMark";

export const MAKER = {
  name: "Tayyab Tahir",
  email: "e.tayyab1024@gmail.com",
  github: "https://github.com/Tayyab-Tahir1",
} as const;

const iconLink =
  "inline-flex size-7 items-center justify-center rounded-[var(--p-radius-1)] text-ink-3 transition-colors hover:bg-sunken hover:text-ink";

export function MakerCredit({ className }: { className?: string }) {
  return (
    <p className={cn("flex flex-wrap items-center gap-x-1.5 text-xs text-ink-3", className)}>
      <span>
        Designed &amp; built by <strong className="font-semibold text-ink-2">{MAKER.name}</strong>
      </span>
      <a href={`mailto:${MAKER.email}`} className={iconLink} aria-label={`Email ${MAKER.name}`} title={MAKER.email}>
        <Mail className="size-3.5" aria-hidden />
      </a>
      <a
        href={MAKER.github}
        target="_blank"
        rel="noopener noreferrer"
        className={iconLink}
        aria-label={`${MAKER.name} on GitHub (opens in a new tab)`}
        title="github.com/Tayyab-Tahir1"
      >
        <GitHubMark className="size-3.5" />
      </a>
    </p>
  );
}
