import { Check, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ProposalView } from "@/lib/auth/governance";
import { formatDateTime } from "@/lib/format";
import { ACTION_LABEL } from "./GovernanceBanner";

type FormAction = (formData: FormData) => Promise<void>;

const STATUS_LABEL = { open: "Open", passed: "Passed", rejected: "Rejected", expired: "Expired", cancelled: "Cancelled" } as const;

/** Admin-removal proposals with vote / cancel controls (server actions passed in by the page). */
export function ProposalList({ proposals, vote, cancel }: { proposals: ProposalView[]; vote: FormAction; cancel: FormAction }) {
  if (proposals.length === 0) {
    return <p className="px-5 pb-5 text-[0.8125rem] text-ink-3">No proposals. Removing or demoting another admin starts one here.</p>;
  }
  return (
    <ul className="grid gap-2 px-5 pb-5" aria-label="Admin proposals">
      {proposals.map((p) => (
        <li key={p.id} data-testid={`proposal-${p.id}`} className="rounded-[var(--panel-radius)] border border-rule bg-surface p-3 text-[0.8125rem]">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p>
              <strong>{p.proposerName}</strong> proposed to {ACTION_LABEL[p.action]} <strong>{p.targetName}</strong>
            </p>
            <span className="text-xs text-ink-2" data-testid="proposal-status">
              {STATUS_LABEL[p.status]}
            </span>
          </div>
          <p className="mt-1 text-xs text-ink-2 tabular-nums">
            Yes {p.yes} · No {p.no} · needs {p.needed} yes of {p.eligible} eligible admins ·{" "}
            {p.status === "open" ? `closes ${formatDateTime(p.expiresAt)}` : `closed ${formatDateTime(p.closedAt)}`}
            {p.myVote && ` · you voted ${p.myVote}`}
          </p>
          {(p.canVote || p.canCancel) && (
            <div className="mt-2 flex flex-wrap gap-1">
              {p.canVote && (
                <>
                  <form action={vote}>
                    <input type="hidden" name="proposalId" value={p.id} />
                    <input type="hidden" name="vote" value="yes" />
                    <Button size="xs" variant="outline">
                      <Check aria-hidden /> Vote yes
                    </Button>
                  </form>
                  <form action={vote}>
                    <input type="hidden" name="proposalId" value={p.id} />
                    <input type="hidden" name="vote" value="no" />
                    <Button size="xs" variant="outline">
                      <X aria-hidden /> Vote no
                    </Button>
                  </form>
                </>
              )}
              {p.canCancel && (
                <form action={cancel}>
                  <input type="hidden" name="proposalId" value={p.id} />
                  <Button size="xs" variant="ghost">
                    Cancel proposal
                  </Button>
                </form>
              )}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
