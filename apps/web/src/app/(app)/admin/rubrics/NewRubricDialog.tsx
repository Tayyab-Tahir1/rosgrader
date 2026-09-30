"use client";

import { CopyPlus, FilePlus2, FileSpreadsheet, LoaderCircle, Plus, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useActionState, useId, useState } from "react";
import { useFormStatus } from "react-dom";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";
import type { ImportState } from "./actions";

export interface TaskOption {
  id: number;
  title: string;
  courseName: string | null;
}
export interface VersionOption {
  id: number;
  version: number;
  title: string;
  taskTitle: string | null;
  courseName: string | null;
}

type Mode = "blank" | "import" | "duplicate";

const MODES = [
  { id: "blank", label: "Blank sheet", icon: FilePlus2, body: "Build sections, questions and points from scratch." },
  { id: "import", label: "Import from Google Form", icon: FileSpreadsheet, body: "Structure, Numeric-tab points and pictures from an existing form." },
  { id: "duplicate", label: "Duplicate from…", icon: CopyPlus, body: "Copy a published sheet from another task or course." },
] as const;

function Submit({ children }: { children: React.ReactNode }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending}>
      {pending && <LoaderCircle className="animate-spin" aria-hidden />} {children}
    </Button>
  );
}

function TaskSelect({ tasks, id }: { tasks: TaskOption[]; id: string }) {
  return (
    <div className="grid gap-1">
      <Label htmlFor={id} className="text-xs text-ink-2">
        Task (optional)
      </Label>
      <NativeSelect id={id} name="taskId" defaultValue="">
        <option value="">Not linked to a task yet</option>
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

type Actions = {
  create: (fd: FormData) => Promise<void>;
  importForm: (prev: ImportState, fd: FormData) => Promise<ImportState>;
  duplicate: (fd: FormData) => Promise<void>;
};

export function NewRubricDialog({ tasks, versions, actions }: { tasks: TaskOption[]; versions: VersionOption[]; actions: Actions }) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>("blank");
  const [importState, importAction] = useActionState(actions.importForm, {});
  const ids = useId();
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>
          <Plus aria-hidden /> New sheet
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>New grading sheet</DialogTitle>
          <DialogDescription>Every sheet starts as a draft. Publish it to use it for grading.</DialogDescription>
        </DialogHeader>
        <div role="radiogroup" aria-label="How to start" className="grid gap-1.5 sm:grid-cols-3">
          {MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              role="radio"
              aria-checked={mode === m.id}
              onClick={() => setMode(m.id)}
              className={cn("grid gap-1 rounded-[var(--panel-radius)] border p-2.5 text-left", mode === m.id ? "border-accent bg-accent-soft" : "border-rule-strong hover:border-ink-3")}
            >
              <m.icon className="size-4 text-accent" aria-hidden />
              <span className="text-[0.8125rem] font-medium">{m.label}</span>
              <span className="text-[0.6875rem] leading-snug text-ink-2">{m.body}</span>
            </button>
          ))}
        </div>

        {mode === "blank" && (
          <form action={actions.create} className="grid gap-3">
            <div className="grid gap-1">
              <Label htmlFor={`${ids}-title`} className="text-xs text-ink-2">
                Title
              </Label>
              <Input id={`${ids}-title`} name="title" placeholder="e.g. Task 4.1 grading" required />
            </div>
            <TaskSelect tasks={tasks} id={`${ids}-task`} />
            <DialogFooter>
              <Submit>Create draft</Submit>
            </DialogFooter>
          </form>
        )}

        {mode === "import" && (
          <form action={importAction} className="grid gap-3">
            <div className="grid gap-1">
              <Label htmlFor={`${ids}-url`} className="text-xs text-ink-2">
                Published form link
              </Label>
              <Input id={`${ids}-url`} name="formUrl" placeholder="https://docs.google.com/forms/d/e/…/viewform" required />
            </div>
            <div className="grid gap-1">
              <Label htmlFor={`${ids}-edit`} className="text-xs text-ink-2">
                Form edit link — for pictures (optional)
              </Label>
              <Input id={`${ids}-edit`} name="editLink" placeholder="https://docs.google.com/forms/d/…/edit" />
              <p className="text-[0.6875rem] text-ink-3">Pictures come from the Google Forms API with the service account; without it they are listed as missing and can be retried.</p>
            </div>
            <div className="grid gap-1">
              <Label htmlFor={`${ids}-sheet`} className="text-xs text-ink-2">
                Responses sheet id — for points from the Numeric tab (optional)
              </Label>
              <Input id={`${ids}-sheet`} name="responsesSheetId" placeholder="1AbC…" />
            </div>
            <TaskSelect tasks={tasks} id={`${ids}-itask`} />
            {importState.error && (
              <p role="alert" className="flex items-center gap-1.5 text-xs text-danger">
                <TriangleAlert className="size-3.5" aria-hidden /> {importState.error}
              </p>
            )}
            {importState.result && (
              <div role="status" className="grid gap-1 rounded-[var(--panel-radius)] bg-sunken p-3 text-xs">
                <p className="font-medium">
                  {importState.result.outcome === "unchanged" ? "Nothing changed since the last import" : `Imported “${importState.result.title}”`} ·{" "}
                  {importState.result.weightsApplied ? "points from the Numeric tab" : "no points yet"} · {importState.result.attached} picture(s)
                </p>
                {importState.result.missingImages.length > 0 && <p className="text-warn">Missing pictures: {importState.result.missingImages.join(" · ")}</p>}
                {importState.result.warnings.map((w) => (
                  <p key={w} className="text-ink-2">
                    {w}
                  </p>
                ))}
                <Link href={`/admin/rubrics/${importState.result.rubricId}/edit?v=${importState.result.versionId}`} className="font-medium text-accent hover:underline">
                  Open in the builder →
                </Link>
              </div>
            )}
            <DialogFooter>
              <Submit>Import</Submit>
            </DialogFooter>
          </form>
        )}

        {mode === "duplicate" && (
          <form action={actions.duplicate} className="grid gap-3">
            {versions.length === 0 ? (
              <p className="text-xs text-ink-2">No published sheets yet — publish one first.</p>
            ) : (
              <>
                <div className="grid gap-1">
                  <Label htmlFor={`${ids}-src`} className="text-xs text-ink-2">
                    Copy from
                  </Label>
                  <NativeSelect id={`${ids}-src`} name="versionId" required>
                    {versions.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.title} · v{v.version}
                        {v.taskTitle ? ` · ${v.courseName ? `${v.courseName} ` : ""}${v.taskTitle}` : ""}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
                <div className="grid gap-1">
                  <Label htmlFor={`${ids}-dtitle`} className="text-xs text-ink-2">
                    New title (optional)
                  </Label>
                  <Input id={`${ids}-dtitle`} name="title" placeholder="Defaults to “… (copy)”" />
                </div>
                <TaskSelect tasks={tasks} id={`${ids}-dtask`} />
              </>
            )}
            {versions.length > 0 && (
              <DialogFooter>
                <Submit>Duplicate</Submit>
              </DialogFooter>
            )}
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
