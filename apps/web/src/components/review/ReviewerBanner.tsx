import { UserCog } from "lucide-react";
import Link from "next/link";
import type { ReviewerFallback } from "@/lib/review/reviewer";

/** Shown to every admin: a course's chosen reviewing admin stopped being an admin since they were chosen, so the first admin reviews. */
export function ReviewerBanner({ fallbacks }: { fallbacks: ReviewerFallback[] }) {
  if (fallbacks.length === 0) return null;
  return (
    <div role="region" aria-label="Reviewing admin" data-testid="reviewer-banner" className="border-b border-warn/50 bg-warn-bg/60 px-5 py-2 text-[0.8125rem]">
      {fallbacks.map((f) => (
        <p key={f.courseId} className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <UserCog className="size-4 shrink-0 text-warn" aria-hidden />
          <span>
            <strong>{f.chosenName}</strong> is not the reviewing admin any more (they stopped being an admin after they were chosen), so <strong>{f.reviewerName}</strong> reviews the grades of {f.courseName} until the first admin picks someone.
          </span>
          <Link href="/admin/settings#reviewer" className="font-medium text-accent hover:underline">
            Reviewing admin settings
          </Link>
        </p>
      ))}
    </div>
  );
}
