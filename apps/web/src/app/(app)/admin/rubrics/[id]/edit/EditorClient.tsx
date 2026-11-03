"use client";

import { CopyPlus, Eye, ImageDown, Link2, LoaderCircle, PencilLine, SpellCheck, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useId, useState } from "react";
import { useFormStatus } from "react-dom";
import { RubricBuilder, type SaveResult } from "@/components/rubric/builder/RubricBuilder";
import { VersionStatus } from "@/components/rubric/VersionStatus";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { uploadMedia } from "@/lib/media/upload-client";
import type { Rubric, RubricStatus } from "@/lib/rubrics/model";
import type { RetryState } from "../../actions";
import type { SheetActionState } from "../../../tasks/sheet-actions";
import { UpdateFromLink } from "../../../tasks/[task]/settings/SheetPanel";
import { type RescoreActions, RescoreDialog } from "./RescoreDialog";

export interface EditorActions {
  save: (versionId: number, content: Rubric) => Promise<SaveResult>;
  publish: (versionId: number) => Promise<string | null>;
  newVersion: (fd: FormData) => Promise<void>;
  assign: (fd: FormData) => Promise<void>;
  duplicate: (fd: FormData) => Promise<void>;
  deleteDraft: (fd: FormData) => Promise<void>;
  retryImages: (prev: RetryState, fd: FormData) => Promise<RetryState>;
  rescore: RescoreActions;
  /** Publish (if needed) + assign to one task — "Use for <task> now". */
  putInUse: (taskId: number, versionId: number) => Promise<{ error?: string; ok?: string }>;
  updateFromLink: (p: SheetActionState, fd: FormData) => Promise<SheetActionState>;
}

export interface EditorClientProps {
  rubricId: number;
  versionId: number;
  status: RubricStatus;
  /** Server-side revision (updatedAt) — a change remounts the builder with the server's content. */
  revision: string;
  content: Rubric;
  versions: { id: number; version: number; status: RubricStatus }[];
  openDraftId: number | null;
  tasks: { id: number; title: string; courseName: string | null }[];
  assignedTask: string | null;
  /** Tasks graded with this version (the ones whose older grades can be re-scored). */
  assignedTasks: { id: number; title: string }[];
  missingImages: number;
  notice: string | null;
  /** The task this sheet belongs to (offered right after Publish; Update from link when it has a form link). */
  sheetTask: { id: number; title: string; hasLink: boolean } | null;
  actions: EditorActions;
}

/** Shown right after Publish: put the new version in use for the sheet's task without a separate assign step. */
function PublishedDialog({ open, onClose, version, versionId, task, putInUse }: {
  open: boolean;
  onClose: () => void;
  version: number;
  versionId: number;
  task: EditorClientProps["sheetTask"];
  putInUse: EditorActions["putInUse"];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const use = async () => {
    if (!task) return;
    setBusy(true);
    const out = await putInUse(task.id, versionId);
    setBusy(false);
    if (out.error) return setError(out.error);
    onClose();
    router.push(`?v=${versionId}&notice=assigned`);
    router.refresh();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (o) return;
        setError(null);
        onClose();
      }}
    >
      <DialogContent data-testid="published-dialog">
        <DialogHeader>
          <DialogTitle>Published v{version}</DialogTitle>
          <DialogDescription>
            {task ? `Graders of ${task.title} still see the version in use until you switch. Grades already given keep their own version.` : "Use it for a task with “Use for a task”."}
          </DialogDescription>
        </DialogHeader>
        {error && <p role="alert" className="text-xs text-danger">{error}</p>}
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => {
              setError(null);
              onClose();
            }}
          >
            Not now
          </Button>
          {task && (
            <Button onClick={use} disabled={busy} data-testid="use-now">
              <Link2 aria-hidden /> Use for {task.title} now
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Pending({ children, ...props }: React.ComponentProps<typeof Button>) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending} {...props}>
      {pending && <LoaderCircle className="animate-spin" aria-hidden />} {children}
    </Button>
  );
}

function TaskField({ tasks, name = "taskId", optional }: { tasks: EditorClientProps["tasks"]; name?: string; optional?: boolean }) {
  const id = useId();
  return (
    <div className="grid gap-1">
      <Label htmlFor={id} className="text-xs text-ink-2">
        Task
      </Label>
      <NativeSelect id={id} name={name} required={!optional} defaultValue={optional ? "" : undefined}>
        {optional && <option value="">Not linked to a task yet</option>}
        {tasks.map((t) => (
          <option key={t.id} value={t.id}>
            {t.courseName ? `${t.courseName} · ` : ""}
            {t.title}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}

export function EditorClient(props: EditorClientProps) {
  const router = useRouter();
  const { rubricId, versionId, status, content, actions } = props;
  const editable = status === "draft";
  const [retry, retryAction] = useActionState(actions.retryImages, {});
  const versionSelect = useId();
  const current = props.versions.find((v) => v.id === versionId);
  const [justPublished, setJustPublished] = useState(false);

  const toolbar = (
    <>
      <span className="inline-flex items-center gap-1.5">
        <Label htmlFor={versionSelect} className="sr-only">
          Version
        </Label>
        <NativeSelect id={versionSelect} value={String(versionId)} onChange={(e) => router.push(`/admin/rubrics/${rubricId}/edit?v=${e.target.value}`)} className="w-40">
          {props.versions.map((v) => (
            <option key={v.id} value={v.id}>
              v{v.version} · {v.status}
            </option>
          ))}
        </NativeSelect>
      </span>
      <Button variant="outline" size="sm" asChild>
        <Link href={`/admin/rubrics/${rubricId}/preview?v=${versionId}`}>
          <Eye aria-hidden /> Preview
        </Link>
      </Button>
      {!editable &&
        (props.openDraftId ? (
          <Button variant="outline" size="sm" asChild>
            <Link href={`/admin/rubrics/${rubricId}/edit?v=${props.openDraftId}`}>
              <PencilLine aria-hidden /> Open draft
            </Link>
          </Button>
        ) : (
          <form action={actions.newVersion}>
            <input type="hidden" name="rubricId" value={rubricId} />
            <Pending variant="outline" size="sm" data-testid="new-version">
              <PencilLine aria-hidden /> Edit (new version)
            </Pending>
          </form>
        ))}
      {!editable && (
        <Button variant="outline" size="sm" asChild>
          <Link href={`/admin/rubrics/${rubricId}/wording?v=${versionId}`} data-testid="fix-wording" title={`Correct typos in v${current?.version} itself — no new version, grades stay on it`}>
            <SpellCheck aria-hidden /> Fix wording
          </Link>
        </Button>
      )}
      {!editable && (
        <Dialog>
          <DialogTrigger asChild>
            <Button size="sm" data-testid="assign-open">
              <Link2 aria-hidden /> Use for a task
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Grade a task with v{current?.version}</DialogTitle>
              <DialogDescription>Graders of that task will see this version. Grades already given keep their own version.</DialogDescription>
            </DialogHeader>
            {props.tasks.length === 0 ? (
              <p className="text-sm text-ink-2">No tasks yet — add a course from Moodle first.</p>
            ) : (
              <form action={actions.assign} className="grid gap-3">
                <input type="hidden" name="rubricId" value={rubricId} />
                <input type="hidden" name="versionId" value={versionId} />
                <TaskField tasks={props.tasks} />
                <DialogFooter>
                  <Pending>Assign</Pending>
                </DialogFooter>
              </form>
            )}
          </DialogContent>
        </Dialog>
      )}
      {!editable && (
        <Dialog>
          <DialogTrigger asChild>
            <Button variant="outline" size="sm">
              <CopyPlus aria-hidden /> Duplicate
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Duplicate into a new sheet</DialogTitle>
              <DialogDescription>Starts a new draft (v1) from this version — for another task or next year&apos;s course.</DialogDescription>
            </DialogHeader>
            <form action={actions.duplicate} className="grid gap-3">
              <input type="hidden" name="versionId" value={versionId} />
              <div className="grid gap-1">
                <Label htmlFor="dup-title" className="text-xs text-ink-2">
                  Title
                </Label>
                <Input id="dup-title" name="title" defaultValue={`${content.title} (copy)`} />
              </div>
              <TaskField tasks={props.tasks} optional />
              <DialogFooter>
                <Pending>Duplicate</Pending>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
      {!editable && props.assignedTasks.length > 0 && <RescoreDialog versionId={versionId} version={current?.version ?? 0} tasks={props.assignedTasks} actions={actions.rescore} />}
      {editable && content.source === "google_form" && props.missingImages > 0 && (
        <Dialog>
          <DialogTrigger asChild>
            <Button variant="outline" size="sm">
              <ImageDown aria-hidden /> Retry {props.missingImages} missing picture{props.missingImages === 1 ? "" : "s"}
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Fetch missing pictures</DialogTitle>
              <DialogDescription>Pictures are read with the Google Forms API (service account) and stored here, so they never expire.</DialogDescription>
            </DialogHeader>
            <form action={retryAction} className="grid gap-3">
              <input type="hidden" name="versionId" value={versionId} />
              <div className="grid gap-1">
                <Label htmlFor="retry-edit" className="text-xs text-ink-2">
                  Form edit link
                </Label>
                <Input id="retry-edit" name="editLink" placeholder="https://docs.google.com/forms/d/…/edit" required />
              </div>
              {retry.error && <p className="text-xs text-danger">{retry.error}</p>}
              {retry.done && (
                <div role="status" className="grid gap-1 text-xs">
                  <p>
                    {retry.done.attached} picture(s) stored · {retry.done.missing} still missing
                  </p>
                  {retry.done.warnings.map((w) => (
                    <p key={w} className="text-ink-2">
                      {w}
                    </p>
                  ))}
                  {retry.done.attached > 0 && (
                    <Button variant="link" size="xs" onClick={() => router.refresh()} className="justify-self-start px-0">
                      Reload the builder
                    </Button>
                  )}
                </div>
              )}
              <DialogFooter>
                <Pending>Fetch pictures</Pending>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
      {editable && (
        <form
          action={actions.deleteDraft}
          onSubmit={(e) => {
            if (!window.confirm(`Delete draft v${current?.version}? This cannot be undone.`)) e.preventDefault();
          }}
        >
          <input type="hidden" name="rubricId" value={rubricId} />
          <input type="hidden" name="versionId" value={versionId} />
          <Pending variant="destructive" size="sm">
            <Trash2 aria-hidden /> Delete draft
          </Pending>
        </form>
      )}
    </>
  );

  return (
    <>
      {props.notice && (
        <p role="status" className={`mx-5 mt-4 rounded-[var(--panel-radius)] px-3 py-2 text-xs ${props.notice.startsWith("error:") ? "bg-fail-bg text-fail" : "bg-pass-bg text-pass"}`}>
          {props.notice.startsWith("error:") ? props.notice.slice(6) : `Now grading ${props.assignedTask ?? "the task"} with v${current?.version}.`}
        </p>
      )}
      <RubricBuilder
        key={`${versionId}-${status}-${props.revision}`}
        initial={content}
        editable={editable}
        onSave={editable ? (c) => actions.save(versionId, c) : undefined}
        onPublish={
          editable
            ? async () => {
                const err = await actions.publish(versionId);
                if (!err) {
                  // Offer "Use for <task> now" only when the sheet belongs to a task; otherwise "Use for a task" is in the toolbar.
                  setJustPublished(props.sheetTask !== null);
                  router.refresh();
                }
                return err;
              }
            : undefined
        }
        upload={editable ? (file, onProgress) => uploadMedia(file, onProgress) : undefined}
        statusLabel={
          <span className="inline-flex flex-wrap items-center gap-2" data-testid="version-status">
            <VersionStatus status={status} version={current?.version} />
            {props.assignedTask && <span>grading {props.assignedTask}</span>}
            {!editable && (
              <span className="text-ink-3">Read-only — “Edit” starts version {Math.max(...props.versions.map((v) => v.version)) + 1}; “Fix wording” corrects typos in this one.</span>
            )}
          </span>
        }
        toolbar={toolbar}
      />
      {props.sheetTask?.hasLink && content.source === "google_form" && (
        <section aria-label="Update from the Google Form" className="border-t border-rule px-5 py-4">
          <UpdateFromLink taskId={props.sheetTask.id} disabled={false} update={actions.updateFromLink} putInUse={actions.putInUse} />
        </section>
      )}
      <PublishedDialog
        open={justPublished}
        onClose={() => setJustPublished(false)}
        version={current?.version ?? 0}
        versionId={versionId}
        task={props.sheetTask}
        putInUse={actions.putInUse}
      />
    </>
  );
}
