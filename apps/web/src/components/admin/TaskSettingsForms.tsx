"use client";

import { DownloadCloud, FileSearch, Link2, Save } from "lucide-react";
import { useActionState } from "react";
import type { FormPreview, PreviewFormState, SettingsState } from "@/app/(app)/admin/tasks/[task]/settings/actions";
import { SheetResult } from "@/app/(app)/admin/tasks/[task]/settings/SheetPanel";
import type { SheetActionState } from "@/app/(app)/admin/tasks/sheet-actions";
import { Table, Td, Th } from "@/components/data/DataTable";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface Props {
  taskId: number;
  readOnly: boolean;
  mapping: { formUrl: string; responsesSheetId: string; specId: string };
  settings: {
    latePenalty: { enabled: boolean; pointsPerDay: number; cap: number | null; graceMinutes: number };
    allowNegative: boolean;
    similarity: { flag: number; strong: number };
    appendToSheet: boolean;
  };
  specs: string[];
  saveMapping: (p: SettingsState, fd: FormData) => Promise<SettingsState>;
  saveSettings: (p: SettingsState, fd: FormData) => Promise<SettingsState>;
  previewForm: (p: PreviewFormState, fd: FormData) => Promise<PreviewFormState>;
  /** "Load sheet": the pasted link → published sheet in use, in one step. */
  loadSheet: (p: SheetActionState, fd: FormData) => Promise<SheetActionState>;
  putInUse: (taskId: number, versionId: number) => Promise<{ error?: string; ok?: string }>;
  /** The sheet in use and "Update from link". */
  sheetPanel?: React.ReactNode;
}

function Note({ state }: { state: { ok?: string; error?: string } }) {
  if (state.error)
    return (
      <p role="alert" className="text-[0.8125rem] text-danger">
        {state.error}
      </p>
    );
  if (state.ok)
    return (
      <p role="status" className="text-[0.8125rem] text-pass">
        {state.ok}
      </p>
    );
  return null;
}

function Section({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <section className="grid gap-3 border-b border-rule px-5 py-5 lg:grid-cols-[18rem_1fr]">
      <div>
        <h2 className="text-sm font-semibold">{title}</h2>
        <p className="mt-0.5 text-[0.8125rem] text-ink-2">{description}</p>
      </div>
      <div className="max-w-3xl">{children}</div>
    </section>
  );
}

function PreviewTable({ preview }: { preview: FormPreview }) {
  const withWeight = preview.units.filter((u) => u.weight !== null).length;
  return (
    <div className="mt-3 grid gap-2" data-testid="form-preview">
      <p className="text-[0.8125rem]">
        <strong className="font-medium">{preview.title}</strong> · {preview.items} items · {preview.units.length} answerable rows
        {withWeight > 0 && ` · ${withWeight} with points`}
      </p>
      <p className="text-xs text-ink-3">{preview.weightsNote}</p>
      {preview.warnings.length > 0 && <p className="text-xs text-warn">{preview.warnings.join(" · ")}</p>}
      <div className="max-h-80 overflow-y-auto rounded-[var(--panel-radius)] border border-rule">
        <Table aria-label="Form rows">
          <thead>
            <tr>
              <Th>Row</Th>
              <Th>Options</Th>
              <Th className="text-right">Points</Th>
            </tr>
          </thead>
          <tbody>
            {preview.units.map((u) => (
              <tr key={u.key}>
                <Td className="max-w-md text-xs">
                  {u.key}
                  {u.required && <span className="text-danger"> *</span>}
                </Td>
                <Td className="text-xs text-ink-2">{u.options.join(" / ") || "text"}</Td>
                <Td className="text-right font-mono text-xs">{u.weight ?? "—"}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
    </div>
  );
}

/** Task configuration: links (form / sheet / spec) with a parse preview, and grading options. */
export function TaskSettingsForms({ taskId, readOnly, mapping, settings, specs, saveMapping, saveSettings, previewForm, loadSheet, putInUse, sheetPanel }: Props) {
  const [mapState, mapAction, mapPending] = useActionState(saveMapping, {});
  const [loadState, loadAction, loading] = useActionState(loadSheet, {});
  const [setState, setAction, setPending] = useActionState(saveSettings, {});
  const [preview, previewAction, previewing] = useActionState(previewForm, {});
  return (
    <div className="bg-surface">
      <Section title="Links" description="The Google Form is the grading sheet's source; the responses sheet receives saved grades when output is on.">
        <form action={mapAction} className="grid gap-3">
          <input type="hidden" name="taskId" value={taskId} />
          <fieldset disabled={readOnly} className="grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="formUrl">Google Form link</Label>
              <Input id="formUrl" name="formUrl" defaultValue={mapping.formUrl} placeholder="https://docs.google.com/forms/d/e/…/viewform" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="responsesSheetId">Responses sheet (link or id)</Label>
              <Input id="responsesSheetId" name="responsesSheetId" defaultValue={mapping.responsesSheetId} placeholder="https://docs.google.com/spreadsheets/d/…" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="specId">Check spec</Label>
              <Input id="specId" name="specId" defaultValue={mapping.specId} list="spec-ids" placeholder="task-3.1" className="max-w-48 font-mono" />
              <datalist id="spec-ids">
                {specs.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" size="sm" formAction={loadAction} disabled={loading || mapPending} data-testid="load-sheet">
                <DownloadCloud aria-hidden /> {loading ? "Loading the sheet…" : "Load sheet"}
              </Button>
              <Button type="submit" size="sm" variant="outline" disabled={mapPending || loading}>
                <Link2 aria-hidden /> Save links
              </Button>
              <Note state={mapState} />
            </div>
            <p className="text-xs text-ink-3">Load sheet reads the form, publishes it and makes it this task&apos;s grading sheet. Points are set in the app.</p>
            <SheetResult state={loadState} taskId={taskId} choiceAction={loadAction} putInUse={putInUse} />
          </fieldset>
        </form>
        {sheetPanel}
        <form action={previewAction} className="mt-4 border-t border-rule pt-4">
          <input type="hidden" name="taskId" value={taskId} />
          <Button type="submit" size="sm" variant="outline" disabled={previewing || !mapping.formUrl}>
            <FileSearch aria-hidden /> {previewing ? "Reading the form…" : "Parse form"}
          </Button>
          {preview.error && (
            <p role="alert" className="mt-2 text-[0.8125rem] text-danger">
              {preview.error}
            </p>
          )}
          {preview.preview && <PreviewTable preview={preview.preview} />}
        </form>
      </Section>
      <form action={setAction}>
        <input type="hidden" name="taskId" value={taskId} />
        <fieldset disabled={readOnly}>
          <Section title="Similarity" description="Pairs at or above the flag threshold are marked “high similarity — review”; the strong threshold turns the chip red. Never changes a grade.">
            <div className="flex flex-wrap gap-4">
              <div className="grid gap-1.5">
                <Label htmlFor="similarityFlag">Flag at</Label>
                <Input id="similarityFlag" name="similarityFlag" type="number" step="0.05" min="0.05" max="1" defaultValue={settings.similarity.flag} className="w-28" />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="similarityStrong">Strong at</Label>
                <Input id="similarityStrong" name="similarityStrong" type="number" step="0.05" min="0.05" max="1" defaultValue={settings.similarity.strong} className="w-28" />
              </div>
            </div>
          </Section>
          <Section
            title="Automatic late penalty"
            description="Off by default. When on, a visible system adjustment is added on save: −points per started day after the deadline (extensions respected), after the grace period, up to the cap."
          >
            <label className="flex items-center gap-2 text-[0.8125rem]">
              <input type="checkbox" name="penaltyEnabled" defaultChecked={settings.latePenalty.enabled} className="accent-[var(--accent)]" /> Apply a late penalty
            </label>
            <div className="mt-3 flex flex-wrap gap-4">
              <div className="grid gap-1.5">
                <Label htmlFor="penaltyPerDay">Points per day</Label>
                <Input id="penaltyPerDay" name="penaltyPerDay" type="number" step="0.25" min="0" defaultValue={settings.latePenalty.pointsPerDay} className="w-28" />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="penaltyCap">Cap (points)</Label>
                <Input id="penaltyCap" name="penaltyCap" type="number" step="0.25" min="0" defaultValue={settings.latePenalty.cap ?? ""} placeholder="none" className="w-28" />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="penaltyGrace">Grace (minutes)</Label>
                <Input id="penaltyGrace" name="penaltyGrace" type="number" step="1" min="0" defaultValue={settings.latePenalty.graceMinutes} className="w-28" />
              </div>
            </div>
            <label className="mt-3 flex items-center gap-2 text-[0.8125rem]">
              <input type="checkbox" name="allowNegative" defaultChecked={settings.allowNegative} className="accent-[var(--accent)]" /> Final scores may go below 0
            </label>
          </Section>
          <Section title="Output" description="Grades always live in ROSGrader. Optionally also append each saved grade to the task's Google responses sheet (legacy).">
            <label className="flex items-center gap-2 text-[0.8125rem]">
              <input type="checkbox" name="appendToSheet" defaultChecked={settings.appendToSheet} className="accent-[var(--accent)]" /> Append saved grades to the responses sheet
            </label>
          </Section>
          <div className="flex items-center gap-3 px-5 py-4">
            <Button type="submit" size="sm" disabled={setPending}>
              <Save aria-hidden /> Save settings
            </Button>
            <Note state={setState} />
          </div>
        </fieldset>
      </form>
    </div>
  );
}
