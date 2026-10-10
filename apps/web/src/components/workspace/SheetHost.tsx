"use client";

import { CheckCheck, CircleCheckBig, FilePenLine, History, MessageSquarePlus, Send } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { AiSuggestionsPanel } from "@/components/ai/AiSuggestionsPanel";
import type { AiHostConfig, AiPanelResult } from "@/components/ai/types";
import { GradingSheet, type SheetLayout } from "@/components/rubric/GradingSheet";
import type { StudentCodeAssist } from "@/components/rubric/StudentCodeField";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatPoints } from "@/lib/grades/score";
import { rowsToAsk } from "@/lib/ai/ask-rows";
import { type AiPick, aiNotes, applyAiPicks, withAiAnswers } from "@/lib/rubrics/ai-fill";
import { type Answers, type AnswerValue, own, type Rubric, unitsOf } from "@/lib/rubrics/model";
import { scoreRubric } from "@/lib/rubrics/scoring";
import { type AutoAnswers, sameAnswer, seedAnswers, stateOf, usableAuto } from "@/lib/rubrics/sheet";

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
  /**
   * S40 AI check with the grader's own key: runs on its own at the first open of a student (once the analysis is
   * done), fills the rows that need the grader and replaces a checker answer only when the AI is confident; the kept
   * run is shown again on reopening. Never over the grader's own answers (lib/rubrics/ai-fill says which those are).
   */
  /** S44: the Student item is editable while grading (the student's code on record, "Get from Moodle"). */
  studentCode?: StudentCodeAssist;
  ai?: AiHostConfig;
  /** "Possible copying (N students)" chip for the sheet header; opens the compare view. */
  copyChip?: ReactNode;
  /** Rendered next to the sheet in the panel layout (the workspace passes the three panes). */
  children?: (sheet: ReactNode, layout: SheetLayout) => ReactNode;
}

const isEmptyAnswer = (v: AnswerValue | undefined) => v === undefined || v === "" || (Array.isArray(v) && v.length === 0);

/** Remembered per user in this browser; the server reads it for the first render (no layout flash). */
export const LAYOUT_COOKIE = "rg_sheet_layout";

/**
 * Hosts S8's GradingSheet in the review workspace: layout toggle remembered per user (this browser), draft
 * autosave to the server, "Accept all auto", a review summary before Submit, view mode after it and
 * "Edit & resubmit" (confirmation; a correction row goes to the responses sheet).
 */
/** Rows neither the checker nor the AI fills: the locked ones and the Student item (S44: the app's, or the grader's). */
const appFilledKeys = (rubric: Rubric, locked: readonly string[]): string[] => [...locked, ...unitsOf(rubric).filter((u) => u.role === "student_code").map((u) => u.key)];

export function SheetHost(props: SheetHostProps) {
  const router = useRouter();
  // a kept AI run is shown again and applied the same way (the draft, if one was saved, already holds it; a row there
  // holding the checker's answer may be the grader's choice)
  const [answers, setAnswers] = useState<Answers>(() =>
    props.mode === "complete" && props.ai?.kept?.suggestions
      ? applyAiPicks(unitsOf(props.rubric), props.initialAnswers, props.autoAnswers, props.ai.kept.suggestions, { locked: appFilledKeys(props.rubric, props.lockedKeys), checkerMayBeGraders: props.ai.hadDraft })
      : props.initialAnswers,
  );
  const [layout, setLayout] = useState<SheetLayout>(props.initialLayout);
  const [mode, setMode] = useState(props.mode);
  const [resubmit, setResubmit] = useState(false);
  const [confirmEdit, setConfirmEdit] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draftState, setDraftState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const [submitting, startSubmit] = useTransition();
  const dirty = useRef(false);
  // an AI fill is saved at once (not after the usual pause), so reopening finds it in the draft
  const saveSoon = useRef(false);
  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // set while a submit is under way: a late autosave must not recreate the draft the save just removed
  const submittingNow = useRef(false);
  const units = useMemo(() => unitsOf(props.rubric), [props.rubric]);
  const appKeys = useMemo(() => appFilledKeys(props.rubric, props.lockedKeys), [props.rubric, props.lockedKeys]);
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
    }, saveSoon.current ? 0 : 1200);
    saveSoon.current = false;
    draftTimer.current = t;
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- saveDraft is a stable server action
  }, [answers, mode]);

  // rows the grader set since the sheet opened: an AI run never changes them (the ref for a run landing, the state
  // for the "AI checking…" tags)
  const touched = useRef(new Set<string>());
  const [touchedKeys, setTouchedKeys] = useState<ReadonlySet<string>>(new Set());
  const onChange = (a: Answers) => {
    const before = touched.current.size;
    for (const key of new Set([...Object.keys(a), ...Object.keys(answers)])) if (!sameAnswer(own(a, key), own(answers, key))) touched.current.add(key);
    if (touched.current.size !== before) setTouchedKeys(new Set(touched.current));
    // "Draft saved" no longer holds until this change is saved
    setDraftState((d) => (d === "saving" ? d : "idle"));
    dirty.current = true;
    setAnswers(a);
  };
  // the checker's answers as they are when a run lands (a new analysis can arrive while it is under way)
  const autoAnswers = useRef(props.autoAnswers);
  useEffect(() => {
    autoAnswers.current = props.autoAnswers;
  }, [props.autoAnswers]);

  const [aiRun, setAiRun] = useState<AiPanelResult | null>(props.ai?.kept ?? null);
  // S43: answers of the runs before the latest (this visit): a row the grader changed keeps its "AI said" and Undo
  // when Run again no longer answers it
  const [earlierPicks, setEarlierPicks] = useState<readonly AiPick[]>([]);
  const [aiError, setAiError] = useState<string | null>(null);
  // a fresh run's answers just landed: the panel says so until the grader closes the note
  const [aiLanded, setAiLanded] = useState(false);
  const [aiPending, startAi] = useTransition();
  const aiAsked = useRef(false);
  const runAi = (screenshots: boolean, automatic: boolean) => {
    const request = props.ai?.request;
    if (!request) return;
    // "Run again" may update rows that still hold this run's answers; the grader's own stay
    const previous = aiRun?.suggestions ?? [];
    startAi(async () => {
      setAiError(null);
      setAiLanded(false);
      let r: AiPanelResult;
      try {
        r = await request({ screenshots, automatic });
      } catch {
        setAiError("The AI check could not reach the server — Run again to retry.");
        return;
      }
      if (r.error || !r.suggestions) {
        setAiError(r.error ?? "The AI answers could not be fetched.");
        return;
      }
      const picks = r.suggestions;
      setEarlierPicks((e) => [...e.filter((p) => !previous.some((q) => q.key === p.key)), ...previous]);
      setAiRun(r);
      setAiLanded(true);
      setAnswers((a) => {
        const next = applyAiPicks(units, a, autoAnswers.current, picks, { locked: appKeys, touched: touched.current, previous, checkerMayBeGraders: props.ai?.hadDraft });
        if (next !== a) {
          dirty.current = true;
          saveSoon.current = true;
        }
        return next;
      });
    });
  };
  // the first open of a student (analysis done, no kept run for this version) runs it once, without screenshots
  const autoRunAi = props.mode === "complete" && Boolean(props.ai?.hasKey && props.ai.ready && !props.ai.kept);
  useEffect(() => {
    if (!autoRunAi || aiAsked.current) return;
    aiAsked.current = true;
    runAi(false, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per open; runAi reads the latest state when it lands
  }, [autoRunAi]);
  const notes = useMemo(() => aiNotes(units, answers, props.autoAnswers, aiRun?.suggestions ?? []), [units, answers, props.autoAnswers, aiRun]);
  // S43: the sheet treats the AI's own answers like the checker's (Auto — verify, reason, edited/Undo); those rows show
  // that instead of a separate AI marker
  // (the latest run's answer wins; an earlier one counts only while the row holds an answer — an emptied row needs you)
  const sheetAuto = useMemo(() => {
    const kept = earlierPicks.filter((p) => !isEmptyAnswer(own(answers, p.key)));
    return withAiAnswers(units, props.autoAnswers, [...kept, ...(aiRun?.suggestions ?? [])], appKeys);
  }, [units, props.autoAnswers, aiRun, earlierPicks, answers, appKeys]);
  const sheetNotes = useMemo(() => Object.fromEntries(Object.entries(notes).filter(([key]) => own(sheetAuto, key)?.source !== "ai")), [notes, sheetAuto]);
  // while a run is under way: the rows it may change (the ones the server asks about that the grader hasn't set)
  const aiChecking = useMemo(() => {
    if (!aiPending) return undefined;
    const keys = rowsToAsk(units, props.autoAnswers).rows.map((r) => r.unit.key);
    return new Set(keys.filter((k) => !appKeys.includes(k) && !touchedKeys.has(k)));
  }, [aiPending, units, appKeys, props.autoAnswers, touchedKeys]);

  const acceptAllAuto = () => {
    const next: Answers = { ...answers };
    for (const u of units) {
      const a = own(sheetAuto, u.key);
      if (usableAuto(a) && !appKeys.includes(u.key)) next[u.key] = a.answer;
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
    const c = { auto: 0, ai: 0, edited: 0, manual: 0 };
    for (const u of units) {
      if (u.options.length === 0 || appKeys.includes(u.key)) continue;
      if (isEmptyAnswer(own(answers, u.key))) continue;
      const s = stateOf(u, answers, props.autoAnswers);
      const byAi = notes[u.key]?.status === "filled" || notes[u.key]?.status === "changed";
      if (byAi) c.ai += 1;
      else if (s === "auto") c.auto += 1;
      else if (s === "edited") c.edited += 1;
      else c.manual += 1;
    }
    return c;
  }, [answers, units, props.autoAnswers, appKeys, notes]);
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

  const autoCount = units.filter((u) => usableAuto(own(sheetAuto, u.key))).length;
  const sheet = (
    <GradingSheet
      rubric={props.rubric}
      answers={answers}
      autoAnswers={mode === "complete" ? sheetAuto : props.autoAnswers}
      mode={mode}
      layout={layout}
      onLayoutChange={changeLayout}
      onChange={onChange}
      onSubmit={() => setSummaryOpen(true)}
      submitLabel={props.reviewerEdit ? "Review & approve" : resubmit ? "Review & resubmit" : "Review & submit"}
      submitting={submitting}
      lockedKeys={props.lockedKeys}
      aiNotes={mode === "complete" ? sheetNotes : undefined}
      aiChecking={mode === "complete" ? aiChecking : undefined}
      studentCode={mode === "complete" ? props.studentCode : undefined}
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

  const aiPanel =
    props.ai && mode === "complete" ? (
      <AiSuggestionsPanel
        config={props.ai}
        result={aiRun}
        error={aiError}
        pending={aiPending}
        landed={aiLanded}
        onDismissLanded={() => setAiLanded(false)}
        notes={notes}
        onRun={(screenshots) => runAi(screenshots, false)}
        onUse={(key, value) => onChange({ ...answers, [key]: value })}
      />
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
                {counts.auto} auto kept · {counts.ai > 0 ? `${counts.ai} from AI · ` : ""}
                {counts.edited} edited · {counts.manual} answered manually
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
