"use client";

import { Check, Undo2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

type Result = { ok?: true; error?: string };

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
}

/**
 * The reviewer's buttons on an opened grade: Approve (a), Return… (r), next grade (n). "Edit and approve" is the
 * sheet's own edit button (the sheet host switches to its reviewer wording). Only rendered for the effective reviewer.
 * A grade made with an older sheet version (S51) is approved "on v<n>" — it keeps that version — or returned to be
 * regraded with the current one.
 */
export function ReviewActions({
  gradeId,
  studentName,
  approvable,
  returnable,
  blocked,
  expected,
  nextHref,
  listHref,
  approve,
  returnToGrader,
  olderSheet,
}: {
  gradeId: number;
  studentName: string;
  /** false while returned (it can be approved after the grader resubmits) or already approved and unchanged. */
  approvable: boolean;
  returnable: boolean;
  /** Why the actions are off right now (safe mode, real grade); the grade can still be read. */
  blocked?: string | null;
  /** The final score and student-visible text the page showed: the server approves only exactly this. */
  expected: { final: number; feedbackHash: string };
  nextHref: string | null;
  listHref: string;
  approve: (gradeId: number, expectedFinal: number, expectedHash: string, keepOlderSheet: boolean) => Promise<Result>;
  returnToGrader: (gradeId: number, note: string, regrade: boolean) => Promise<Result>;
  /** The grade was made with sheet v`graded` and the task now uses v`current`; not accepted on its version yet. */
  olderSheet?: { graded: number; current: number } | null;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [returning, setReturning] = useState(false);
  const [note, setNote] = useState("");
  const [regrade, setRegrade] = useState(Boolean(olderSheet));
  const [error, setError] = useState<string | null>(null);
  const asRegrade = Boolean(olderSheet) && regrade;
  const advance = () => router.push(nextHref ?? listHref);

  const doApprove = () =>
    start(async () => {
      setError(null);
      const r = await approve(gradeId, expected.final, expected.feedbackHash, Boolean(olderSheet));
      if (r.error) setError(r.error);
      else advance();
    });
  const doReturn = () =>
    start(async () => {
      setError(null);
      const r = await returnToGrader(gradeId, note, asRegrade);
      if (r.error) setError(r.error);
      else {
        setReturning(false);
        setNote("");
        advance();
      }
    });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey || returning || pending) return;
      if (blocked && (e.key === "a" || e.key === "r")) return;
      if (document.querySelector("[role=dialog]")) return;
      if (e.key === "a" && approvable) doApprove();
      else if (e.key === "r" && returnable) setReturning(true);
      else if (e.key === "n") advance();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <span className="flex flex-wrap items-center gap-2" data-testid="review-actions">
      <Button
        size="xs"
        onClick={doApprove}
        disabled={!approvable || pending || Boolean(blocked)}
        title={blocked ?? (olderSheet ? `Keep this grade on sheet v${olderSheet.graded}: it is approved and can be published as it is` : undefined)}
        data-testid="approve-button"
      >
        <Check aria-hidden /> {olderSheet ? `Approve on v${olderSheet.graded}` : "Approve"} <Kbd>a</Kbd>
      </Button>
      <Button size="xs" variant="outline" onClick={() => setReturning(true)} disabled={!returnable || pending || Boolean(blocked)} title={blocked ?? undefined} data-testid="return-button">
        <Undo2 aria-hidden /> Return… <Kbd>r</Kbd>
      </Button>
      <Button asChild size="xs" variant="ghost">
        <Link href={nextHref ?? listHref}>
          Next <Kbd>n</Kbd>
        </Link>
      </Button>
      {blocked && (
        <span data-testid="review-blocked" className="text-xs text-warn">
          {blocked}
        </span>
      )}
      {error && (
        <span role="alert" className="text-xs text-danger" data-testid="review-error">
          {error}
        </span>
      )}
      <Dialog open={returning} onOpenChange={setReturning}>
        <DialogContent data-testid="return-dialog">
          <DialogHeader>
            <DialogTitle>Return this grade to the grader?</DialogTitle>
            <DialogDescription>
              {studentName}&apos;s grade goes back to its grader with your note, and they get an email (student code only). It cannot be published until they resubmit and you approve it.
            </DialogDescription>
          </DialogHeader>
          {olderSheet && (
            <label className="flex items-start gap-2 text-[0.8125rem]" data-testid="return-regrade">
              <input type="checkbox" className="mt-0.5" checked={regrade} onChange={(e) => setRegrade(e.target.checked)} />
              <span>
                Regrade with the current sheet (v{olderSheet.current})
                <span className="block text-xs text-ink-2">
                  The grader gets v{olderSheet.current}; their answers to questions that did not change are carried over from v{olderSheet.graded}.
                </span>
              </span>
            </label>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor="return-note">Note for the grader{asRegrade ? " (optional)" : ""}</Label>
            <Textarea id="return-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} rows={4} placeholder={asRegrade ? "Anything else they should look at?" : "What should they look at?"} />
          </div>
          {error && (
            <p role="alert" className="text-[0.8125rem] text-danger">
              {error}
            </p>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <Button onClick={doReturn} disabled={pending || (!asRegrade && note.trim() === "")} data-testid="confirm-return">
              {asRegrade ? "Return for a regrade" : "Return to grader"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </span>
  );
}
