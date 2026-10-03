"use client";

import { CircleAlert, CircleCheck, Eye, LoaderCircle, Plus, RotateCcw, Send, TriangleAlert } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { addItem, addSection, duplicateItem, moveItem, moveSection, removeItem, removeSection, updateItem, updateSection } from "@/lib/rubrics/builder-ops";
import { hasErrors, type LintIssue, lintRubric } from "@/lib/rubrics/lint";
import { type Answers, type Item, type Rubric, withDerivedKeys } from "@/lib/rubrics/model";
import { scoreRubric } from "@/lib/rubrics/scoring";
import { cn } from "@/lib/utils";
import { GradingSheet, type SheetLayout } from "../GradingSheet";
import type { MediaUrl } from "../SheetMedia";
import { AreaField, Field } from "./fields";
import type { Uploader } from "./MediaEditor";
import { SectionEditor } from "./SectionEditor";

export type SaveResult = { ok: true; savedAt: string } | { ok: false; error: string };

export interface RubricBuilderProps {
  initial: Rubric;
  /** Drafts are editable; published and frozen versions are shown read-only. */
  editable: boolean;
  onSave?: (content: Rubric) => Promise<SaveResult>;
  /** Publish the (saved) draft; resolves to an error message or null. */
  onPublish?: () => Promise<string | null>;
  upload?: Uploader;
  mediaUrl?: MediaUrl;
  /** Extra actions for the header (assign, duplicate, new version, …). */
  toolbar?: ReactNode;
  /** Shown under the title, e.g. "Draft · version 2 · Task 3.1". */
  statusLabel?: ReactNode;
  autosaveMs?: number;
}

type SaveState = "saved" | "dirty" | "saving" | "error";
type Drag = { kind: "item"; sectionId: string; itemId: string } | { kind: "section"; index: number } | null;

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

/**
 * Admin rubric builder: sections, items, grid rows, options with points, required flags, media; reorder by
 * drag or keyboard (move buttons, Alt+↑/↓); lint (errors block publishing); autosave; live preview as a
 * grader using the same GradingSheet the review workspace embeds.
 */
export function RubricBuilder(props: RubricBuilderProps) {
  const { editable, onSave, autosaveMs = 1000 } = props;
  const [draft, setDraft] = useState<Rubric>(props.initial);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [previewAnswers, setPreviewAnswers] = useState<Answers>({});
  const [previewLayout, setPreviewLayout] = useState<SheetLayout>("panel");
  const [previewNotice, setPreviewNotice] = useState<string | null>(null);
  const draftRef = useRef(draft);
  const drag = useRef<Drag>(null);
  const saving = useRef<Promise<boolean> | null>(null);
  const first = useRef(true);
  // Read-only while publishing, so no edit can race the version becoming immutable.
  const disabled = !editable || publishing;
  // The host may pass a new function on every render; only draft changes may schedule a save.
  const onSaveRef = useRef(onSave);
  useEffect(() => {
    onSaveRef.current = onSave;
  });

  const preview = useMemo(() => withDerivedKeys(draft), [draft]);
  const issues = useMemo(() => lintRubric(preview), [preview]);
  const blocking = hasErrors(issues);

  const change = (fn: (r: Rubric) => Rubric) => {
    if (disabled) return;
    if (onSave) setSaveState("dirty");
    setDraft((d) => {
      const next = fn(d);
      draftRef.current = next;
      return next;
    });
  };

  const flush = useCallback(async (): Promise<boolean> => {
    const save = onSaveRef.current;
    if (!save || !editable) return true;
    while (saving.current) await saving.current;
    const snapshot = draftRef.current;
    const run = (async () => {
      setSaveState("saving");
      const res = await save(withDerivedKeys(snapshot)).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : "Save failed" }));
      if (!res.ok) {
        setSaveState("error");
        setError(res.error);
        return false;
      }
      setError(null);
      setSavedAt(res.savedAt);
      setSaveState(draftRef.current === snapshot ? "saved" : "dirty");
      return true;
    })();
    saving.current = run;
    try {
      return await run;
    } finally {
      saving.current = null;
    }
  }, [editable]);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (!editable || !onSaveRef.current) return;
    const t = setTimeout(() => void flush(), autosaveMs);
    return () => clearTimeout(t);
  }, [draft, editable, autosaveMs, flush]);

  useEffect(() => {
    if (saveState !== "dirty" && saveState !== "saving") return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [saveState]);

  // Total/maximum preview: the best and worst score the sheet allows with its current points.
  const range = useMemo(() => {
    const { max, min } = scoreRubric(draft, {});
    return { max, min };
  }, [draft]);

  const publish = async () => {
    if (!props.onPublish) return;
    setPublishing(true);
    setError(null);
    try {
      if (!(await flush())) return;
      const err = await props.onPublish();
      if (err) setError(err);
    } finally {
      setPublishing(false);
    }
  };

  const jumpTo = (issue: LintIssue) => {
    const id = issue.itemId ? `item-${issue.itemId}` : issue.sectionId ? `section-${issue.sectionId}` : null;
    if (!id) return;
    setHighlight(issue.itemId ?? null);
    const el = document.getElementById(id);
    el?.scrollIntoView({ block: "center" });
    el?.querySelector<HTMLElement>("input, textarea")?.focus({ preventScroll: true });
  };

  const dropItemAt = (sectionId: string, index: number) => {
    const d = drag.current;
    drag.current = null;
    if (d?.kind !== "item") return;
    change((r) => moveItem(r, { sectionId: d.sectionId, itemId: d.itemId }, { sectionId, index }));
  };

  return (
    <div className="grid min-h-0 gap-0 lg:grid-cols-[minmax(0,1fr)_minmax(22rem,30rem)]" data-testid="rubric-builder">
      <div className="grid min-w-0 content-start gap-4 p-5">
        <div className="grid gap-3">
          <Field label="Sheet title" value={draft.title} disabled={disabled} onChange={(e) => change((r) => ({ ...r, title: e.target.value }))} className="[&_input]:h-10 [&_input]:text-base [&_input]:font-semibold" />
          <AreaField label="Description for graders (optional)" value={draft.description} disabled={disabled} onChange={(e) => change((r) => ({ ...r, description: e.target.value }))} />
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs text-ink-2">{props.statusLabel}</span>
            <span className={cn("text-xs", range.max > 0 ? "text-ink-2" : "font-medium text-warn")} data-testid="sheet-max" aria-live="polite">
              {range.max > 0 ? `Maximum ${range.max} points` : "No points yet — set the points"}
              {range.min < 0 && ` · lowest ${range.min}`}
            </span>
            {editable && onSave && (
              <span className="inline-flex items-center gap-1 text-xs text-ink-3" aria-live="polite" data-testid="save-state">
                {saveState === "saving" && (
                  <>
                    <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> Saving…
                  </>
                )}
                {saveState === "dirty" && "Unsaved changes"}
                {saveState === "saved" && (savedAt ? `Saved ${formatTime(savedAt)}` : "All changes saved")}
                {saveState === "error" && <span className="text-danger">Not saved</span>}
              </span>
            )}
            <span className="flex-1" />
            {props.toolbar}
            {editable && props.onPublish && (
              <Button onClick={publish} disabled={blocking || publishing || saveState === "saving"} data-testid="publish">
                <Send aria-hidden /> {publishing ? "Publishing…" : "Publish"}
              </Button>
            )}
          </div>
          {error && (
            <p role="alert" className="flex items-center gap-1.5 rounded-[var(--panel-radius)] bg-fail-bg px-3 py-2 text-xs text-fail">
              <CircleAlert className="size-3.5 shrink-0" aria-hidden /> {error}
            </p>
          )}
        </div>

        {issues.length > 0 ? (
          <div className="grid gap-1 rounded-[var(--panel-radius)] border border-rule bg-surface p-3" data-testid="lint-issues">
            <p className="text-xs font-semibold">
              {blocking ? "Fix these before publishing" : "Checks"} · {issues.filter((i) => i.level === "error").length} errors · {issues.filter((i) => i.level === "warning").length} warnings
            </p>
            <ul className="grid gap-0.5">
              {issues.map((issue, i) => (
                <li key={`${issue.code}-${i}`}>
                  <button type="button" onClick={() => jumpTo(issue)} className={cn("flex w-full items-start gap-1.5 rounded-[var(--p-radius-1)] px-1 py-0.5 text-left text-xs hover:bg-sunken", issue.level === "error" ? "text-fail" : "text-warn")}>
                    {issue.level === "error" ? <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden /> : <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />}
                    <span>
                      <span className="sr-only">{issue.level}: </span>
                      {issue.message}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="flex items-center gap-1.5 text-xs text-pass">
            <CircleCheck className="size-3.5" aria-hidden /> Ready to publish — no problems found.
          </p>
        )}

        {draft.sections.map((section, i) => (
          <SectionEditor
            key={section.id}
            section={section}
            index={i}
            count={draft.sections.length}
            disabled={disabled}
            upload={props.upload}
            mediaUrl={props.mediaUrl}
            highlightedItemId={highlight}
            onChange={(patch) => change((r) => updateSection(r, section.id, patch))}
            onMove={(to) => change((r) => moveSection(r, i, to))}
            onRemove={() => {
              if (section.items.length === 0 || window.confirm(`Delete section “${section.title}” and its ${section.items.length} item(s)?`)) change((r) => removeSection(r, section.id));
            }}
            onAddItem={(type) => {
              let created = "";
              change((r) => {
                const out = addItem(r, section.id, type);
                created = out.itemId;
                return out.rubric;
              });
              requestAnimationFrame(() => document.getElementById(`item-${created}`)?.querySelector<HTMLElement>("input")?.focus());
            }}
            onItemChange={(item) => change((r) => updateItem(r, section.id, item.id, () => item))}
            onItemAddMedia={(itemId, m) => change((r) => updateItem(r, section.id, itemId, (i) => ({ ...i, media: [...(i.media ?? []), m] }) as Item))}
            onAddSectionMedia={(m) => change((r) => ({ ...r, sections: r.sections.map((s) => (s.id === section.id ? { ...s, media: [...(s.media ?? []), m] } : s)) }))}
            onItemMove={(itemId, to) => change((r) => moveItem(r, { sectionId: section.id, itemId }, { sectionId: section.id, index: to }))}
            onItemRemove={(itemId) => change((r) => removeItem(r, section.id, itemId))}
            onItemDuplicate={(itemId) => change((r) => duplicateItem(r, section.id, itemId))}
            onDragItem={(itemId) => {
              drag.current = { kind: "item", sectionId: section.id, itemId };
            }}
            onDropAt={(index) => dropItemAt(section.id, index)}
            onDragSection={() => {
              drag.current = { kind: "section", index: i };
            }}
            onDropSection={() => {
              const d = drag.current;
              drag.current = null;
              if (d?.kind === "section") change((r) => moveSection(r, d.index, i));
              else if (d?.kind === "item") dropItemAt(section.id, 0);
            }}
          />
        ))}
        {editable && (
          <div>
            <Button variant="outline" onClick={() => change((r) => addSection(r))}>
              <Plus aria-hidden /> Add section
            </Button>
          </div>
        )}
      </div>

      <aside aria-label="Preview as grader" className="min-w-0 border-t border-rule bg-bg lg:sticky lg:top-[var(--bar-h)] lg:max-h-[calc(100dvh-var(--bar-h))] lg:self-start lg:overflow-auto lg:border-t-0 lg:border-l">
        <div className="flex items-center justify-between gap-2 border-b border-rule bg-surface px-4 py-2">
          <p className="inline-flex items-center gap-1.5 text-xs font-semibold">
            <Eye className="size-3.5" aria-hidden /> Preview as grader
          </p>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => {
              setPreviewAnswers({});
              setPreviewNotice(null);
            }}
          >
            <RotateCcw aria-hidden /> Reset answers
          </Button>
        </div>
        {previewNotice && (
          <p role="status" className="mx-4 mt-3 rounded-[var(--panel-radius)] bg-graded-bg px-3 py-2 text-xs text-graded" data-testid="preview-notice">
            {previewNotice}
          </p>
        )}
        <div className="bg-surface">
          <GradingSheet
            key={previewLayout}
            rubric={preview}
            answers={previewAnswers}
            mode="complete"
            layout={previewLayout}
            onLayoutChange={setPreviewLayout}
            onChange={(a) => {
              setPreviewAnswers(a);
              setPreviewNotice(null);
            }}
            onSubmit={() => setPreviewNotice("Preview only — every required item is answered, so a grader could submit now. Nothing was saved.")}
            submitLabel="Submit (preview)"
            showPoints
            mediaUrl={props.mediaUrl}
            className={previewLayout === "full" ? "p-4" : undefined}
          />
        </div>
      </aside>
    </div>
  );
}
