"use client";

import { FileSpreadsheet, Link2, ShieldCheck, Upload } from "lucide-react";
import { useRef, useState } from "react";
import type { ResponsesImportSummary } from "@/lib/history/responses/summary";
import { Button } from "@/components/ui/button";

function Samples({ title, rows }: { title: string; rows: string[] }) {
  if (rows.length === 0) return null;
  return (
    <div className="grid gap-0.5">
      <p className="text-xs font-medium text-ink-2">{title}</p>
      <ul className="grid gap-0.5 text-xs text-ink-3">
        {rows.map((r, i) => (
          <li key={i}>{r}</li>
        ))}
      </ul>
    </div>
  );
}

export interface LinkTargets {
  users: { id: number; name: string }[];
  /** Unclaimed Excel names of the course (graders who have not joined). */
  pending: { id: number; name: string }[];
}

type LinkAction = (prev: { ok?: string; error?: string }, fd: FormData) => Promise<{ ok?: string; error?: string }>;

/** "This is…": link one unmatched sheet email to an app user or an Excel name, then re-run the dry run. */
function WhoIsThis({ email, targets, link, onLinked, disabled }: { email: string; targets: LinkTargets; link: LinkAction; onLinked: () => void; disabled: boolean }) {
  const [choice, setChoice] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    const fd = new FormData();
    fd.set("email", email);
    fd.set("target", choice);
    setBusy(true);
    setError(null);
    try {
      const r = await link({}, fd);
      if (r.error) setError(r.error);
      else onLinked();
    } finally {
      setBusy(false);
    }
  }
  return (
    <li className="flex flex-wrap items-center gap-2 text-xs">
      <span className="font-mono">{email}</span>
      <select
        aria-label={`This is… ${email}`}
        value={choice}
        onChange={(e) => setChoice(e.target.value)}
        disabled={disabled || busy}
        className="rounded-[var(--control-radius)] border border-rule-strong bg-surface px-1.5 py-0.5"
      >
        <option value="">Choose…</option>
        {targets.users.length > 0 && (
          <optgroup label="App users">
            {targets.users.map((u) => (
              <option key={`u${u.id}`} value={`user:${u.id}`}>
                {u.name}
              </option>
            ))}
          </optgroup>
        )}
        {targets.pending.length > 0 && (
          <optgroup label="Not joined yet (workbook names)">
            {targets.pending.map((p) => (
              <option key={`p${p.id}`} value={`pending:${p.id}`}>
                {p.name}
              </option>
            ))}
          </optgroup>
        )}
      </select>
      <Button type="button" size="sm" variant="outline" aria-label={`Link ${email}`} disabled={disabled || busy || !choice} onClick={save}>
        <Link2 aria-hidden /> Link
      </Button>
      {error && (
        <span role="alert" className="text-danger">
          {error}
        </span>
      )}
    </li>
  );
}

/**
 * Upload a responses sheet (.xlsx) into one task as past grading (S26 fallback; the linked sheet syncs on its own).
 * Dry run first; Apply sends that dry run's fingerprint and the server refuses when anything changed since.
 */
export function ResponsesImport({ disabled, tasks, targets, link }: { disabled: boolean; tasks: { id: number; title: string }[]; targets: LinkTargets; link: LinkAction }) {
  const form = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState<"dry-run" | "apply" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<ResponsesImportSummary | null>(null);
  const [fingerprint, setFingerprint] = useState<string | null>(null);
  /** Bumped by every request and every change: a dry-run response for an older generation is dropped. */
  const generation = useRef(0);
  const invalidate = () => {
    generation.current += 1;
    setSummary(null);
    setFingerprint(null);
  };

  async function send(mode: "dry-run" | "apply") {
    if (!form.current) return;
    const data = new FormData(form.current);
    const file = data.get("file");
    if (!(file instanceof File) || file.size === 0) {
      setError("Choose the responses sheet (.xlsx) first.");
      return;
    }
    data.set("mode", mode);
    if (mode === "apply" && fingerprint) data.set("fingerprint", fingerprint);
    const gen = ++generation.current;
    setBusy(mode);
    setError(null);
    try {
      const res = await fetch("/admin/import-export/responses", { method: "POST", body: data });
      const body = await res.json();
      if (mode === "dry-run" && gen !== generation.current) return;
      if (!res.ok) throw new Error(body.error ?? "Import failed");
      const result = body as ResponsesImportSummary;
      setSummary(result);
      setFingerprint(mode === "dry-run" && result.fingerprint ? result.fingerprint : null);
    } catch (e) {
      if (mode === "apply" || gen === generation.current) setError(e instanceof Error ? e.message : "Import failed");
    } finally {
      setBusy(null);
    }
  }

  const c = summary?.counts;
  return (
    <div className="grid gap-4">
      <form ref={form} className="flex flex-wrap items-center gap-3" onSubmit={(e) => e.preventDefault()}>
        <label className="flex items-center gap-2 text-[0.8125rem]">
          Task
          <select
            name="taskId"
            disabled={disabled}
            onChange={invalidate}
            className="rounded-[var(--control-radius)] border border-rule-strong bg-surface px-2 py-1 text-[0.8125rem]"
          >
            {tasks.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-[0.8125rem]">
          <FileSpreadsheet className="size-4 text-ink-3" aria-hidden />
          <span className="sr-only">Responses sheet</span>
          <input
            type="file"
            name="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            disabled={disabled}
            onChange={invalidate}
            className="text-[0.8125rem] file:mr-2 file:rounded-[var(--control-radius)] file:border file:border-rule-strong file:bg-surface file:px-2.5 file:py-1 file:text-[0.8125rem]"
          />
        </label>
        <Button type="button" variant="outline" size="sm" disabled={disabled || busy !== null} onClick={() => send("dry-run")}>
          <ShieldCheck aria-hidden /> {busy === "dry-run" ? "Checking…" : "Dry run"}
        </Button>
        <Button type="button" size="sm" disabled={disabled || busy !== null || !fingerprint} onClick={() => send("apply")} title={fingerprint ? undefined : "Run a dry run first"}>
          <Upload aria-hidden /> {busy === "apply" ? "Applying…" : "Apply"}
        </Button>
      </form>
      {error && (
        <p role="alert" className="text-[0.8125rem] text-danger">
          {error}
        </p>
      )}
      {summary && c && (
        <div className="grid gap-2" data-testid="responses-summary">
          <p className="text-[0.8125rem]">
            {summary.mode === "apply" && summary.applied ? (
              <strong className="text-pass">
                Applied: {summary.applied.created} new, {summary.applied.updated} updated, {summary.applied.unchanged} unchanged, {summary.applied.removed}{" "}
                removed.
              </strong>
            ) : (
              <strong>Dry run — nothing was written.</strong>
            )}{" "}
            {c.rows} rows · {c.matched} matched · {c.unmatchedStudent} unmatched student · {c.unmatchedGrader} unmatched grader · {c.codeOnly} matched by
            code only · {c.codeNoEmail} matched by code (no email) · {c.duplicates} earlier gradings · {c.noGrade} without a grade · {c.create} to add, {c.update} to update, {c.unchanged}{" "}
            unchanged, {c.remove} to remove.
          </p>
          {summary.warnings.length > 0 && <p className="text-xs text-warn">{summary.warnings.join(" · ")}</p>}
          {summary.mode === "dry-run" && summary.unmatchedEmails.length > 0 && (
            <div className="grid gap-1">
              <p className="text-xs font-medium text-ink-2">Who is this? Link each sheet email to a person — the dry run runs again.</p>
              <ul className="grid gap-1" aria-label="Unmatched grader emails">
                {summary.unmatchedEmails.map((email) => (
                  <WhoIsThis key={email} email={email} targets={targets} link={link} disabled={disabled || busy !== null} onLinked={() => void send("dry-run")} />
                ))}
              </ul>
            </div>
          )}
          <Samples title="Unmatched students (not imported)" rows={summary.samples.unmatchedStudent} />
          <Samples title="Unmatched graders (kept under the sheet's name)" rows={summary.samples.unmatchedGrader} />
          <Samples title="Matched by grader code only — confirm (kept under the sheet's email, not attributed)" rows={summary.samples.codeOnly} />
          <Samples title="Matched by grader code on rows without an email (attributed — check)" rows={summary.samples.codeNoEmail} />
          <Samples title="No longer in the sheet (removed on Apply)" rows={summary.samples.remove} />
          <Samples title="Graded more than once (the latest is the result)" rows={summary.samples.duplicates} />
          <Samples title="Rows without a grade" rows={summary.samples.noGrade} />
          <Samples title="Rows skipped" rows={summary.samples.skipped} />
        </div>
      )}
    </div>
  );
}
