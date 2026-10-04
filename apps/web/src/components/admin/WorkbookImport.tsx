"use client";

import { FileSpreadsheet, ShieldCheck, Upload, UserRoundPlus } from "lucide-react";
import { useRef, useState } from "react";
import type { ImportSummary } from "@/lib/excel/summary";
import { Table, Td, Th } from "@/components/data/DataTable";
import { Button } from "@/components/ui/button";

function List<T>({ title, rows, head, cells }: { title: string; rows: T[]; head: string[]; cells: (r: T) => (string | number | null)[] }) {
  if (rows.length === 0) return null;
  return (
    <details className="rounded-[var(--panel-radius)] border border-rule bg-surface" open={rows.length <= 12}>
      <summary className="px-3 py-2 text-[0.8125rem] font-medium">
        {title} <span className="font-mono text-xs text-ink-3">{rows.length}</span>
      </summary>
      <div className="max-h-72 overflow-y-auto border-t border-rule">
        <Table>
          <thead>
            <tr>
              {head.map((h) => (
                <Th key={h}>{h}</Th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 500).map((r, i) => (
              <tr key={i}>
                {cells(r).map((c, j) => (
                  <Td key={j} className="text-xs">
                    {c ?? "—"}
                  </Td>
                ))}
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
    </details>
  );
}

const yesNo = (v: boolean | null) => (v === null ? null : v ? "yes" : "no");

function graderCell(g: ImportSummary["graders"][number]): string {
  if (g.status === "matched") return g.userName;
  if (g.status === "ambiguous") return `ambiguous: ${g.candidates.map((c) => c.userName).join(", ")}`;
  if (g.status === "pending") return "no account yet — kept until they join";
  return "no active user";
}

/** Upload the grading workbook: dry run shows the diff; apply writes it (one transaction, audited). */
export function WorkbookImport({ disabled, courseId }: { disabled: boolean; courseId: number }) {
  const form = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState<"dry-run" | "apply" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  /** What the last dry run vouched for: Apply sends its Replace choice and fingerprint, and the server refuses a mismatch. */
  const [checked, setChecked] = useState<{ fingerprint: string; overwrite: boolean } | null>(null);
  /** Bumped by every request and every change: a dry-run response for an older generation is dropped. */
  const generation = useRef(0);
  const invalidate = () => {
    generation.current += 1;
    setSummary(null);
    setChecked(null);
  };

  async function send(mode: "dry-run" | "apply") {
    if (!form.current) return;
    const data = new FormData(form.current);
    const file = data.get("file");
    if (!(file instanceof File) || file.size === 0) {
      setError("Choose the .xlsx workbook first.");
      return;
    }
    data.set("mode", mode);
    const overwrite = data.get("overwrite") === "on";
    if (mode === "apply" && checked) {
      data.set("dryRunOverwrite", checked.overwrite ? "on" : "off");
      data.set("fingerprint", checked.fingerprint);
    }
    // the server refuses when the current course changed since this page was opened (another tab)
    data.set("courseId", String(courseId));
    const gen = ++generation.current;
    setBusy(mode);
    setError(null);
    try {
      const res = await fetch("/admin/import-export/xlsx", { method: "POST", body: data });
      const body = await res.json();
      // a dry run for a file or Replace choice that changed since is dropped; an Apply's outcome always shows (it wrote)
      if (mode === "dry-run" && gen !== generation.current) return;
      if (!res.ok) throw new Error(body.error ?? "Import failed");
      const result = body as ImportSummary;
      setSummary(result);
      setChecked(mode === "dry-run" && result.fingerprint ? { fingerprint: result.fingerprint, overwrite } : null);
    } catch (e) {
      if (mode === "apply" || gen === generation.current) setError(e instanceof Error ? e.message : "Import failed");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="grid gap-4">
      <form ref={form} className="flex flex-wrap items-center gap-3" onSubmit={(e) => e.preventDefault()}>
        <label className="flex items-center gap-2 text-[0.8125rem]">
          <FileSpreadsheet className="size-4 text-ink-3" aria-hidden />
          <span className="sr-only">Workbook</span>
          <input
            type="file"
            name="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            disabled={disabled}
            onChange={invalidate}
            className="text-[0.8125rem] file:mr-2 file:rounded-[var(--control-radius)] file:border file:border-rule-strong file:bg-surface file:px-2.5 file:py-1 file:text-[0.8125rem]"
          />
        </label>
        <label className="flex items-center gap-1.5 text-[0.8125rem] text-ink-2">
          {/* a different choice changes what Apply does: it needs a new dry run */}
          <input type="checkbox" name="overwrite" onChange={invalidate} className="accent-[var(--accent)]" /> Replace app allocations that differ
        </label>
        <Button type="button" variant="outline" size="sm" disabled={disabled || busy !== null} onClick={() => send("dry-run")}>
          <ShieldCheck aria-hidden /> {busy === "dry-run" ? "Checking…" : "Dry run"}
        </Button>
        <Button type="button" size="sm" disabled={disabled || busy !== null || !checked} onClick={() => send("apply")} title={checked ? undefined : "Run a dry run first"}>
          <Upload aria-hidden /> {busy === "apply" ? "Applying…" : "Apply"}
        </Button>
      </form>
      {error && (
        <p role="alert" className="text-[0.8125rem] text-danger">
          {error}
        </p>
      )}
      {summary && (
        <div className="grid gap-2" data-testid="import-summary">
          <p className="text-[0.8125rem]">
            {summary.mode === "apply" && summary.applied ? (
              <strong className="text-pass">
                Applied: {summary.applied.codes} codes, {summary.applied.allocations} allocations, {summary.applied.marks} done marks,{" "}
                {summary.applied.pending} rows kept for graders without an account, {summary.applied.retired} history rows replaced.
              </strong>
            ) : (
              <strong>Dry run — nothing was written.</strong>
            )}{" "}
            {summary.matchedStudents} students matched · {summary.unmatched.length} unmatched · {summary.codes.length} code changes ·{" "}
            {summary.allocations.length} allocation changes · {summary.marks.length} mark changes.
          </p>
          {summary.warnings.length > 0 && <p className="text-xs text-warn">{summary.warnings.join(" · ")}</p>}
          {summary.unknownTaskSheets.length > 0 && <p className="text-xs text-warn">Sheets with no matching task: {summary.unknownTaskSheets.join(", ")}</p>}
          {(summary.retired.length > 0 || summary.reclaims.length > 0) && (
            <ul className="grid gap-1 rounded-[var(--panel-radius)] border border-warn/40 bg-warn-bg px-3 py-2 text-[0.8125rem] text-warn" aria-label="Changes that replace existing data">
              {summary.retired.map((t, i) => (
                <li key={`retired-${i}`}>{t}</li>
              ))}
              {summary.reclaims.map((t, i) => (
                <li key={`reclaim-${i}`}>{t}</li>
              ))}
            </ul>
          )}
          {summary.pending.length > 0 && (
            <ul className="grid gap-1 rounded-[var(--panel-radius)] border border-rule bg-sunken px-3 py-2" aria-label="Graders without an account">
              {summary.pending.map((p) => (
                <li key={p.nameKey} className="flex items-center gap-2 text-[0.8125rem]">
                  <UserRoundPlus className="size-4 shrink-0 text-ink-3" aria-hidden />
                  <span>
                    {p.label}
                    {!p.isNew && <span className="text-ink-3"> · already kept from an earlier import</span>}
                  </span>
                </li>
              ))}
              <li className="text-xs text-ink-3">Invite them from Admin → Users and pick their name; their rows move to them on first sign-in.</li>
            </ul>
          )}
          <List
            title="Graders"
            rows={summary.graders}
            head={["In workbook", "Matches"]}
            cells={(g) => [g.excelName, graderCell(g)]}
          />
          <List title="Student codes" rows={summary.codes} head={["Student", "From", "To", "Conflict"]} cells={(c) => [c.student, c.from, c.to, c.conflict]} />
          <List title="Allocations" rows={summary.allocations} head={["Task", "Student", "Change", "From", "To"]} cells={(a) => [a.task, a.student, a.action, a.from, a.to]} />
          <List
            title="Done / comments / HW submitted"
            rows={summary.marks}
            head={["Task", "Student", "Change", "Done", "HW submitted", "Overview", "Comments"]}
            cells={(m) => [m.task, m.student, m.action, m.done ? "yes" : "no", yesNo(m.hwSubmitted), yesNo(m.overviewDone), m.comments]}
          />
          <List title="Unmatched rows" rows={summary.unmatched} head={["Sheet", "Row", "Name", "Why"]} cells={(u) => [u.sheet, u.row, u.name, u.reason]} />
          <List
            title="Matched by name (tolerant) — check these"
            rows={summary.tolerant}
            head={["Sheet", "Row", "Name in workbook", "Student"]}
            cells={(t) => [t.sheet, t.row, t.name, t.student]}
          />
          <List
            title="Overview sheet disagrees with task sheets"
            rows={summary.overviewMismatches}
            head={["Student", "Task", "Overview", "Task sheet"]}
            cells={(m) => [m.student, m.task, String(m.overview), String(m.sheet)]}
          />
        </div>
      )}
    </div>
  );
}
