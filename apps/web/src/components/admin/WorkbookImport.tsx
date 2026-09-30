"use client";

import { FileSpreadsheet, ShieldCheck, Upload } from "lucide-react";
import { useRef, useState } from "react";
import type { ImportSummary } from "@/app/(app)/admin/import-export/xlsx/route";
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

/** Upload the grading workbook: dry run shows the diff; apply writes it (one transaction, audited). */
export function WorkbookImport({ disabled, courseId }: { disabled: boolean; courseId: number }) {
  const form = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState<"dry-run" | "apply" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const [checkedName, setCheckedName] = useState<string | null>(null);

  async function send(mode: "dry-run" | "apply") {
    if (!form.current) return;
    const data = new FormData(form.current);
    const file = data.get("file");
    if (!(file instanceof File) || file.size === 0) {
      setError("Choose the .xlsx workbook first.");
      return;
    }
    data.set("mode", mode);
    // the server refuses when the current course changed since this page was opened (another tab)
    data.set("courseId", String(courseId));
    setBusy(mode);
    setError(null);
    try {
      const res = await fetch("/admin/import-export/xlsx", { method: "POST", body: data });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Import failed");
      setSummary(body as ImportSummary);
      setCheckedName(mode === "dry-run" ? file.name : null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Import failed");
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
            onChange={() => {
              setSummary(null);
              setCheckedName(null);
            }}
            className="text-[0.8125rem] file:mr-2 file:rounded-[var(--control-radius)] file:border file:border-rule-strong file:bg-surface file:px-2.5 file:py-1 file:text-[0.8125rem]"
          />
        </label>
        <label className="flex items-center gap-1.5 text-[0.8125rem] text-ink-2">
          <input type="checkbox" name="overwrite" className="accent-[var(--accent)]" /> Replace app allocations that differ
        </label>
        <Button type="button" variant="outline" size="sm" disabled={disabled || busy !== null} onClick={() => send("dry-run")}>
          <ShieldCheck aria-hidden /> {busy === "dry-run" ? "Checking…" : "Dry run"}
        </Button>
        <Button type="button" size="sm" disabled={disabled || busy !== null || !checkedName} onClick={() => send("apply")} title={checkedName ? undefined : "Run a dry run first"}>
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
                Applied: {summary.applied.codes} codes, {summary.applied.allocations} allocations, {summary.applied.marks} done marks.
              </strong>
            ) : (
              <strong>Dry run — nothing was written.</strong>
            )}{" "}
            {summary.matchedStudents} students matched · {summary.unmatched.length} unmatched · {summary.codes.length} code changes ·{" "}
            {summary.allocations.length} allocation changes · {summary.marks.length} mark changes.
          </p>
          {summary.warnings.length > 0 && <p className="text-xs text-warn">{summary.warnings.join(" · ")}</p>}
          {summary.unknownTaskSheets.length > 0 && <p className="text-xs text-warn">Sheets with no matching task: {summary.unknownTaskSheets.join(", ")}</p>}
          <List
            title="Graders"
            rows={summary.graders}
            head={["In workbook", "Matches"]}
            cells={(g) => [g.excelName, g.status === "matched" ? g.userName : g.status === "ambiguous" ? `ambiguous: ${g.candidates.map((c) => c.userName).join(", ")}` : "no active user"]}
          />
          <List title="Student codes" rows={summary.codes} head={["Student", "From", "To", "Conflict"]} cells={(c) => [c.student, c.from, c.to, c.conflict]} />
          <List title="Allocations" rows={summary.allocations} head={["Task", "Student", "Change", "From", "To"]} cells={(a) => [a.task, a.student, a.action, a.from, a.to]} />
          <List title="Done / comments" rows={summary.marks} head={["Task", "Student", "Change", "Done", "Comments"]} cells={(m) => [m.task, m.student, m.action, m.done ? "yes" : "no", m.comments]} />
          <List title="Unmatched rows" rows={summary.unmatched} head={["Sheet", "Row", "Name", "Why"]} cells={(u) => [u.sheet, u.row, u.name, u.reason]} />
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
