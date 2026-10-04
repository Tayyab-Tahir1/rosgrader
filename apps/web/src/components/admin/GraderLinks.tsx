"use client";

import { Link2Off } from "lucide-react";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import type { GraderLinkRow } from "@/lib/history/responses/links";
import type { LinkSuggestionRow } from "@/lib/history/responses/suggestions";

type State = { ok?: string; error?: string };
type Act = (p: State, fd: FormData) => Promise<State>;

function Notice({ state }: { state: State }) {
  return (
    <>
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
    </>
  );
}

/** First sign-ins whose (unvouched) email matched imported rows: the admin links or dismisses each (S26b). */
function Suggestions({ suggestions, resolve, disabled }: { suggestions: LinkSuggestionRow[]; resolve: Act; disabled: boolean }) {
  const [state, action, pending] = useActionState<State, FormData>(resolve, {});
  if (suggestions.length === 0 && !state.ok && !state.error) return null;
  return (
    <div className="grid gap-1">
      <ul className="grid gap-1 text-[0.8125rem]" aria-label="Suggested links">
        {suggestions.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center gap-2">
            <span>
              {s.user} (Moodle username {s.username}) signed in with a self-set Moodle email matching {s.rows} imported {s.rows === 1 ? "row" : "rows"} (
              <span className="font-mono text-xs">{s.email}</span>) — link?
            </span>
            <form action={action} className="flex gap-1">
              <input type="hidden" name="suggestionId" value={s.id} />
              <Button type="submit" name="decision" value="link" size="sm" variant="outline" aria-label={`Link ${s.email} to ${s.user}`} disabled={disabled || pending}>
                Link
              </Button>
              <Button type="submit" name="decision" value="dismiss" size="sm" variant="ghost" aria-label={`Dismiss ${s.email}`} disabled={disabled || pending}>
                Dismiss
              </Button>
            </form>
          </li>
        ))}
      </ul>
      <Notice state={state} />
    </div>
  );
}

/** Admin → Import/Export → the sheet-email links an admin made ("this email is …"), each removable (audited). */
export function GraderLinks({ links, suggestions, remove, resolve, disabled }: { links: GraderLinkRow[]; suggestions: LinkSuggestionRow[]; remove: Act; resolve: Act; disabled: boolean }) {
  const [state, action, pending] = useActionState<State, FormData>(remove, {});
  // the status stays when the last link goes, so the empty text is inside the same wrapper
  return (
    <div className="grid gap-2">
      <Suggestions suggestions={suggestions} resolve={resolve} disabled={disabled} />
      {links.length === 0 ? (
        <p className="text-xs text-ink-3">No links yet — make them from a responses-sheet dry run (“This is…”).</p>
      ) : (
        <ul className="grid gap-1 text-[0.8125rem]" aria-label="Grader email links" data-testid="grader-links">
          {links.map((l) => (
            <li key={l.id} className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs">{l.email}</span>
              <span className="text-ink-2">→ {l.target}</span>
              <span className="text-xs text-ink-3">{l.targetKind === "pending" ? "not joined yet" : "app user"}</span>
              <form action={action}>
                <input type="hidden" name="linkId" value={l.id} />
                <Button type="submit" size="sm" variant="ghost" aria-label={`Remove link ${l.email}`} disabled={disabled || pending}>
                  <Link2Off aria-hidden /> Remove
                </Button>
              </form>
            </li>
          ))}
        </ul>
      )}
      <Notice state={state} />
    </div>
  );
}
