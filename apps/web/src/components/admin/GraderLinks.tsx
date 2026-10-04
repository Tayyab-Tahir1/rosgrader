"use client";

import { Link2Off } from "lucide-react";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import type { GraderLinkRow } from "@/lib/history/responses/links";

type State = { ok?: string; error?: string };

/** Admin → Import/Export → the sheet-email links an admin made ("this email is …"), each removable (audited). */
export function GraderLinks({
  links,
  remove,
  disabled,
}: {
  links: GraderLinkRow[];
  remove: (p: State, fd: FormData) => Promise<State>;
  disabled: boolean;
}) {
  const [state, action, pending] = useActionState<State, FormData>(remove, {});
  // the status stays when the last link goes, so the empty text is inside the same wrapper
  return (
    <div className="grid gap-2">
      {links.length === 0 ? (
        <p className="text-xs text-ink-3">
          No links yet — make them from a responses-sheet dry run (“This is…”).
        </p>
      ) : (
        <ul
          className="grid gap-1 text-[0.8125rem]"
          aria-label="Grader email links"
          data-testid="grader-links"
        >
          {links.map((l) => (
            <li key={l.id} className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs">{l.email}</span>
              <span className="text-ink-2">→ {l.target}</span>
              <span className="text-xs text-ink-3">
                {l.targetKind === "pending" ? "not joined yet" : "app user"}
              </span>
              <form action={action}>
                <input type="hidden" name="linkId" value={l.id} />
                <Button
                  type="submit"
                  size="sm"
                  variant="ghost"
                  aria-label={`Remove link ${l.email}`}
                  disabled={disabled || pending}
                >
                  <Link2Off aria-hidden /> Remove
                </Button>
              </form>
            </li>
          ))}
        </ul>
      )}
      {state.error && (
        <p role="alert" className="text-xs text-danger">
          {state.error}
        </p>
      )}
      {state.ok && (
        <p role="status" className="text-xs text-pass">
          {state.ok}
        </p>
      )}
    </div>
  );
}
