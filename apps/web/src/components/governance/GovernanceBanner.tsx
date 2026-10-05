import { ShieldPlus, Vote } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import type { AdminAddition, ProposalView } from "@/lib/auth/governance";
import { formatDateTime } from "@/lib/format";
import { dismissAdminAdditionsAction } from "./actions";

export const ACTION_LABEL = { remove: "remove", demote: "demote to grader" } as const;

/**
 * Shown to every admin, on every page: open admin-removal proposals, and admins added in the last 7 days
 * (any single admin may add admins, so everyone sees it happen). Each admin may dismiss the additions they have seen.
 */
export function GovernanceBanner({ proposals, additions = [] }: { proposals: ProposalView[]; additions?: AdminAddition[] }) {
  if (proposals.length === 0 && additions.length === 0) return null;
  return (
    <div role="region" aria-label="Admin governance" className="border-b border-warn/50 bg-warn-bg/60 px-5 py-2 text-[0.8125rem]">
      {additions.length > 0 && (
        <div className="flex items-start gap-3">
          <ul data-testid="admin-additions" aria-label="Admins added recently" className="grid flex-1 gap-0.5">
            {additions.map((a) => (
              <li key={a.id} className="flex items-center gap-2">
                <ShieldPlus className="size-4 shrink-0 text-ink-3" aria-hidden />
                <span>
                  {a.text} <span className="text-ink-3">· {formatDateTime(a.at)}</span>
                </span>
              </li>
            ))}
          </ul>
          <form action={dismissAdminAdditionsAction}>
            <input type="hidden" name="upTo" value={Math.max(...additions.map((a) => a.id))} />
            <Button type="submit" variant="ghost" size="sm" data-testid="admin-additions-dismiss" aria-label="Dismiss these admin notices">
              Dismiss
            </Button>
          </form>
        </div>
      )}
      {proposals.length > 0 && <Proposals proposals={proposals} />}
    </div>
  );
}

function Proposals({ proposals }: { proposals: ProposalView[] }) {
  return (
    <div data-testid="governance-banner">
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
