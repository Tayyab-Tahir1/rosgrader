import { Vote } from "lucide-react";
import Link from "next/link";
import type { ProposalView } from "@/lib/auth/governance";
import { formatDateTime } from "@/lib/format";

export const ACTION_LABEL = { remove: "remove", demote: "demote to grader" } as const;

/** Shown to every admin, on every page, while an admin-removal proposal is open. */
export function GovernanceBanner({ proposals }: { proposals: ProposalView[] }) {
  if (proposals.length === 0) return null;
  return (
    <div role="region" aria-label="Open admin proposals" className="border-b border-warn/50 bg-warn-bg/60 px-5 py-2 text-[0.8125rem]" data-testid="governance-banner">
      {proposals.map((p) => (
        <p key={p.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Vote className="size-4 shrink-0 text-warn" aria-hidden />
          <span>
            <strong>{p.proposerName}</strong> proposes to {ACTION_LABEL[p.action]} <strong>{p.targetName}</strong>.{" "}
            <span className="tabular-nums">
              {p.yes} of {p.needed} yes votes
            </span>{" "}
            · closes {formatDateTime(p.expiresAt)}
            {p.myVote && <span className="text-ink-2"> · you voted {p.myVote}</span>}
          </span>
          <Link href="/admin/users#governance" className="font-medium text-accent hover:underline">
            {p.canVote ? "Review and vote" : "View"}
          </Link>
        </p>
      ))}
    </div>
  );
}
