"use client";

import { CheckCheck, CircleCheckBig, FilePenLine, History, MessageSquarePlus, Send } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { AiSuggestionsPanel } from "@/components/ai/AiSuggestionsPanel";
import type { AiHostConfig } from "@/components/ai/types";
import { GradingSheet, type SheetLayout } from "@/components/rubric/GradingSheet";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatPoints } from "@/lib/grades/score";
import { type Answers, own, type Rubric, unitsOf } from "@/lib/rubrics/model";
import { scoreRubric } from "@/lib/rubrics/scoring";
import { type AutoAnswers, seedAnswers, stateOf, usableAuto } from "@/lib/rubrics/sheet";

export type SubmitResult = { ok?: boolean; error?: string; points?: number; sheet?: string; conflict?: "already_submitted" };

export interface SheetHostProps {
  rubric: Rubric;
  versionId: number;
  initialAnswers: Answers;
  initialLayout: SheetLayout;
  autoAnswers: AutoAnswers;
  lockedKeys: string[];
  /** View (submitted / someone else's grade) or complete. */
  mode: "view" | "complete";
  submittedInfo?: ReactNode;
  /** Shown above the sheet in both modes (e.g. "Graded with sheet v1; the task now uses v2 — …"). */
  notice?: string | null;
  /** Admin or the grader who submitted: "Edit & resubmit" is offered in view mode. */
  canResubmit: boolean;
  /** The reviewing admin: the edit button reads "Edit and approve" and saving approves the new version. */
  reviewerEdit?: boolean;
  /** Shown on top of the sheet in both modes (the reviewer's return note, the review state). */
  banner?: ReactNode;
  /** The task appends to a Google responses sheet (Submit label and summary say so). */
  toSheet: boolean;
  nextHref: string | null;
  /** One line per failed check ("Publishes /velocity: topic is /vel"), offered for the comment to the student. */
  commentSnippets: string[];
  saveDraft: (answers: Answers) => Promise<{ ok?: boolean; error?: string }>;
  submit: (answers: Answers, versionId: number, confirmResubmit: boolean) => Promise<SubmitResult>;
  /** Evidence one-liner click → open the file in the code pane (panel layout). */
  onEvidence?: (key: string) => void;
  /** Optional AI suggestions for the rows that need the grader (never automatic, never pre-selected). */
  ai?: AiHostConfig;
  /** "Possible copying (N students)" chip for the sheet header; opens the compare view. */
  copyChip?: ReactNode;
  /** Rendered next to the sheet in the panel layout (the workspace passes the three panes). */
  children?: (sheet: ReactNode, layout: SheetLayout) => ReactNode;
}

/** Remembered per user in this browser; the server reads it for the first render (no layout flash). */
export const LAYOUT_COOKIE = "rg_sheet_layout";

/**
 * Hosts S8's GradingSheet in the review workspace: layout toggle remembered per user (this browser), draft
 * autosave to the server, "Accept all auto", a review summary before Submit, view mode after it and
 * "Edit & resubmit" (confirmation; a correction row goes to the responses sheet).
 */
export function SheetHost(props: SheetHostProps) {
  const router = useRouter();
  const [answers, setAnswers] = useState<Answers>(props.initialAnswers);
  const [layout, setLayout] = useState<SheetLayout>(props.initialLayout);
  const [mode, setMode] = useState(props.mode);
  const [resubmit, setResubmit] = useState(false);
  const [confirmEdit, setConfirmEdit] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draftState, setDraftState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const [submitting, startSubmit] = useTransition();
  const dirty = useRef(false);
  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // set while a submit is under way: a late autosave must not recreate the draft the save just removed
  const submittingNow = useRef(false);
  const units = useMemo(() => unitsOf(props.rubric), [props.rubric]);
  // The report can arrive after the sheet mounted (analysis on open): pre-select its suggestions for rows that
  // are still unanswered, never over the grader's own answers.
  const [seededWith, setSeededWith] = useState(props.autoAnswers);
  if (seededWith !== props.autoAnswers) {
    setSeededWith(props.autoAnswers);
    if (mode === "complete") setAnswers((a) => seedAnswers(props.rubric, props.autoAnswers, a));
  }

  const changeLayout = (l: SheetLayout) => {
    setLayout(l);
    document.cookie = `${LAYOUT_COOKIE}=${l}; path=/; max-age=31536000; samesite=lax`;
  };

  // Draft autosave: 1.2 s after the last change, only while completing.
  useEffect(() => {
    if (mode !== "complete" || !dirty.current) return;
    const t = setTimeout(async () => {
      draftTimer.current = null;
      if (submittingNow.current) return;
      setDraftState("saving");
      const r = await props.saveDraft(answers);
      setDraftState(r.ok ? "saved" : "failed");
    }, 1200);
    draftTimer.current = t;
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- saveDraft is a stable server action
  }, [answers, mode]);

  const onChange = (a: Answers) => {
    dirty.current = true;
    setAnswers(a);
  };

  const acceptAllAuto = () => {
    const next: Answers = { ...answers };
    for (const u of units) {
      const a = own(props.autoAnswers, u.key);
      if (usableAuto(a) && !props.lockedKeys.includes(u.key)) next[u.key] = a.answer;
    }
    onChange(next);
  };

  const commentUnit = units.find((u) => u.role === "student_comment");
  const insertSnippets = () => {
    if (!commentUnit) return;
    const current = own(answers, commentUnit.key);
    const text = typeof current === "string" ? current : "";
    const fresh = props.commentSnippets.filter((l) => !text.includes(l));
    if (fresh.length === 0) return;
    onChange({ ...answers, [commentUnit.key]: `${text}${text && !text.endsWith("\n") ? "\n" : ""}${fresh.map((l) => `- ${l}`).join("\n")}` });
  };

  const counts = useMemo(() => {
    const c = { auto: 0, edited: 0, manual: 0 };
    for (const u of units) {
      if (u.options.length === 0 || props.lockedKeys.includes(u.key)) continue;
      const v = own(answers, u.key);
      if (v === undefined || v === "" || (Array.isArray(v) && v.length === 0)) continue;
      const s = stateOf(u, answers, props.autoAnswers);
      if (s === "auto") c.auto += 1;
      else if (s === "edited") c.edited += 1;
      else c.manual += 1;
    }
    return c;
  }, [answers, units, props.autoAnswers, props.lockedKeys]);
  const score = scoreRubric(props.rubric, answers);
  const comment = (role: string) => {
    const u = units.find((x) => x.role === role);
    const v = u ? own(answers, u.key) : undefined;
    return typeof v === "string" ? v : "";
  };

  const doSubmit = () =>
    startSubmit(async () => {
      setError(null);
      if (draftTimer.current) clearTimeout(draftTimer.current);
      draftTimer.current = null;
      submittingNow.current = true;
      const r = await props.submit(answers, props.versionId, resubmit).finally(() => {
        submittingNow.current = false;
      });
      if (r.ok) {
        setSummaryOpen(false);
        setMode("view");
        setResubmit(false);
        dirty.current = false;
        router.refresh();
      } else {
        setError(r.error ?? "The grade could not be saved");
      }
    });

  const autoCount = units.filter((u) => usableAuto(own(props.autoAnswers, u.key))).length;
  const sheet = (
    <GradingSheet
      rubric={props.rubric}
      answers={answers}
      autoAnswers={props.autoAnswers}
      mode={mode}
      layout={layout}
      onLayoutChange={changeLayout}
      onChange={onChange}
      onSubmit={() => setSummaryOpen(true)}
      submitLabel={props.reviewerEdit ? "Review & approve" : resubmit ? "Review & resubmit" : "Review & submit"}
      submitting={submitting}
      lockedKeys={props.lockedKeys}
      showPoints
      onEvidence={props.onEvidence ? (key) => props.onEvidence?.(key) : undefined}
      submittedInfo={
        mode === "view" ? (
          <span className="flex flex-wrap items-center gap-2" data-testid="submitted-actions">
            {props.submittedInfo}
            {props.canResubmit && (
              <Button size="xs" variant="outline" onClick={() => setConfirmEdit(true)}>
                <FilePenLine aria-hidden /> {props.reviewerEdit ? "Edit and approve" : "Edit & resubmit"}
              </Button>
            )}
            {props.nextHref && (
              <Button asChild size="xs">
                <Link href={props.nextHref}>Next student</Link>
              </Button>
            )}
          </span>
        ) : undefined
      }
      headerExtra={
        mode === "complete" || props.copyChip ? (
          <span className="flex items-center gap-2 text-xs text-ink-3">
            {props.copyChip}
            {mode === "complete" && (
              <>
                {autoCount > 0 && (
                  <Button size="xs" variant="ghost" onClick={acceptAllAuto} data-testid="accept-all-auto">
                    <CheckCheck aria-hidden /> Accept all auto
                  </Button>
                )}
                {commentUnit && props.commentSnippets.length > 0 && (
                  <Button size="xs" variant="ghost" onClick={insertSnippets} data-testid="insert-snippets" title={props.commentSnippets.join("\n")}>
                    <MessageSquarePlus aria-hidden /> Failed checks → comment
                  </Button>
                )}
                <span aria-live="polite" data-testid="draft-state">
                  {draftState === "saving" ? "Saving draft…" : draftState === "saved" ? "Draft saved" : draftState === "failed" ? "Draft not saved" : ""}
                </span>
              </>
            )}
          </span>
        ) : undefined
      }
      footerNote={
        props.reviewerEdit
          ? "Saving stores your edits as a new version, approves it and tells the grader what changed."
          : props.toSheet
            ? "Submit saves the grade in ROSGrader; once the reviewing admin approves it, it is appended to the task's responses sheet."
            : "Submit saves the grade in ROSGrader and sends it to the reviewing admin."
      }
    />
  );

  const aiAnswered = useMemo(() => {
    const out: Record<string, string> = {};
    for (const u of units) {
      const v = own(answers, u.key);
      if (typeof v === "string" && v) out[u.key] = v;
    }
    return out;
  }, [answers, units]);
  const useNarrative = (text: string) => {
    if (!commentUnit) return;
    const current = own(answers, commentUnit.key);
    const existing = typeof current === "string" ? current.trim() : "";
    onChange({ ...answers, [commentUnit.key]: existing ? `${existing}\n\n${text}` : text });
  };
  const aiPanel =
    props.ai && mode === "complete" ? (
      <AiSuggestionsPanel config={props.ai} answered={aiAnswered} onAccept={(key, option) => onChange({ ...answers, [key]: option })} onUseNarrative={useNarrative} />
    ) : null;

  const banner = props.banner ? <div data-testid="review-banner">{props.banner}</div> : null;
  const withNotice = props.notice ? (
    <>
      {banner}
      <p role="note" className="mx-4 mt-3 flex items-start gap-1.5 rounded-[var(--p-radius-2)] border border-warn/30 bg-warn-bg px-3 py-2 text-xs text-warn" data-testid="older-sheet-notice">
        <History className="mt-px size-3.5 shrink-0" aria-hidden /> {props.notice}
      </p>
      {aiPanel}
      {sheet}
    </>
  ) : aiPanel || banner ? (
    <>
      {banner}
      {aiPanel}
      {sheet}
    </>
  ) : (
    sheet
  );

  return (
    <>
      {props.children ? props.children(withNotice, mode === "view" ? "panel" : layout) : withNotice}
      <Dialog open={summaryOpen} onOpenChange={setSummaryOpen}>
        <DialogContent className="max-w-lg" data-testid="submit-summary">
          <DialogHeader>
            <DialogTitle>{props.reviewerEdit ? "Save and approve this grade?" : resubmit ? "Resubmit this grade?" : "Submit this grade?"}</DialogTitle>
            <DialogDescription>
              {props.reviewerEdit
                ? "Your edits become a new version that is approved straight away. The grader stays the grader and is told what changed; the earlier version stays in the history."
                : resubmit
                  ? "The earlier grade stays in the history and the reviewing admin looks at the new version."
                  : "The grade is stored in ROSGrader and waits for the reviewing admin's approval."}
            </DialogDescription>
          </DialogHeader>
          <dl className="grid gap-1.5 text-[0.8125rem]">
            <div className="flex justify-between">
              <dt className="text-ink-2">Points (rubric)</dt>
              <dd className="font-mono font-semibold" data-testid="summary-points">
                {formatPoints(score.points)} <span className="font-normal text-ink-3">of {formatPoints(score.max)}</span>
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-ink-2">Rows</dt>
              <dd data-testid="summary-counts">
                {counts.auto} auto kept · {counts.edited} edited · {counts.manual} answered manually
              </dd>
            </div>
          </dl>
          <div className="grid gap-2 text-[0.8125rem]">
            <p className="font-medium">Comment to the student</p>
            <p className="max-h-28 overflow-auto rounded-[var(--p-radius-2)] bg-sunken p-2 whitespace-pre-wrap text-ink-2">{comment("student_comment") || "—"}</p>
            <p className="font-medium">Comment to the teachers</p>
            <p className="max-h-20 overflow-auto rounded-[var(--p-radius-2)] bg-sunken p-2 whitespace-pre-wrap text-ink-2">{comment("teacher_comment") || "—"}</p>
          </div>
          {error && (
            <p role="alert" className="text-[0.8125rem] text-danger">
              {error}
            </p>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Keep editing</Button>
            </DialogClose>
            <Button onClick={doSubmit} disabled={submitting} data-testid="confirm-submit">
              <Send aria-hidden /> {submitting ? "Submitting…" : props.reviewerEdit ? "Save and approve" : resubmit ? "Resubmit for review" : "Submit for review"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={confirmEdit} onOpenChange={setConfirmEdit}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CircleCheckBig className="size-4 text-graded" aria-hidden /> {props.reviewerEdit ? "Edit and approve this grade?" : "Edit a submitted grade?"}
            </DialogTitle>
            <DialogDescription>
              {props.reviewerEdit
                ? "Change the answers or comments, then save: the result is approved at once and the grader is told. The earlier version stays in the history."
                : "You can change the answers and submit again; the reviewing admin looks at the new version. The earlier grade stays in the history."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <Button
              onClick={() => {
                setConfirmEdit(false);
                setResubmit(true);
                setMode("complete");
              }}
            >
              {props.reviewerEdit ? "Edit and approve" : "Edit & resubmit"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
