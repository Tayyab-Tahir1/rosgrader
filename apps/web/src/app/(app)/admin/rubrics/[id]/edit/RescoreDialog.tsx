"use client";

import { Calculator, LoaderCircle, TriangleAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { Table, Td, Th, Tr } from "@/components/data/DataTable";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";
import type { RescorePreviewState } from "../../actions";

export interface RescoreActions {
  preview: (versionId: number, taskId: number) => Promise<RescorePreviewState>;
  apply: (versionId: number, taskId: number) => Promise<{ error: string } | { applied: number; changed: number; skipped: number }>;
}

const fmt = (n: number | null) => (n === null ? "—" : String(n));
const signed = (n: number | null) => (n === null ? "—" : n > 0 ? `+${n}` : n === 0 ? "0" : `−${Math.abs(n)}`);

/**
 * "Re-score existing grades with version n": pick a task graded with this version, preview old/new scores
 * per student (rows that no longer fit are "needs regrade" and skipped), then apply in one go.
 */
export function RescoreDialog({ versionId, version, tasks, actions }: { versionId: number; version: number; tasks: { id: number; title: string }[]; actions: RescoreActions }) {
  const router = useRouter();
  const selectId = useId();
  const [taskId, setTaskId] = useState(tasks[0]?.id ?? 0);
  const [state, setState] = useState<RescorePreviewState | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const load = (id: number) =>
    start(async () => {
      setResult(null);
      setState(await actions.preview(versionId, id));
    });
  const apply = () =>
    start(async () => {
      const res = await actions.apply(versionId, taskId);
      if ("error" in res) setResult(res.error);
      else {
        setResult(`Re-scored ${res.applied} grade(s): ${res.changed} changed, ${res.skipped} need a regrade.`);
        setState(await actions.preview(versionId, taskId));
        router.refresh();
      }
    });

  const rows = state && "preview" in state ? state.preview.rows : [];
  const applicable = rows.filter((r) => r.status !== "needs_regrade").length;

  return (
    <Dialog onOpenChange={(open) => open && load(taskId)}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" data-testid="rescore-open">
          <Calculator aria-hidden /> Re-score grades
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>Re-score existing grades with v{version}</DialogTitle>
          <DialogDescription>
            Grades given with an older version move to v{version} and are re-scored with its points. Only answers to questions whose text is unchanged carry over; anything that no longer fits
            needs a regrade and is skipped. The previous score stays in the grade&apos;s history.
          </DialogDescription>
        </DialogHeader>
        {tasks.length > 1 && (
          <div className="grid max-w-sm gap-1">
            <Label htmlFor={selectId} className="text-xs text-ink-2">
              Task
            </Label>
            <NativeSelect
              id={selectId}
              value={taskId}
              onChange={(e) => {
                const id = Number(e.target.value);
                setTaskId(id);
                load(id);
              }}
            >
              {tasks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </NativeSelect>
          </div>
        )}
        {state && "error" in state && (
          <p role="alert" className="flex items-center gap-1.5 text-xs text-danger">
            <TriangleAlert className="size-3.5" aria-hidden /> {state.error}
          </p>
        )}
        {pending && !state && (
          <p className="flex items-center gap-1.5 text-xs text-ink-2">
            <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> Working out the new scores…
          </p>
        )}
        {state && "preview" in state && (
          <div className="max-h-[50vh] overflow-auto rounded-[var(--panel-radius)] border border-rule">
            {rows.length === 0 ? (
              <p className="px-4 py-6 text-sm text-ink-2" data-testid="rescore-empty">
                Every grade of {state.preview.taskTitle} already uses v{version}.
              </p>
            ) : (
              <Table aria-label="Re-score preview">
                <thead>
                  <tr>
                    <Th>Student</Th>
                    <Th>Grader</Th>
                    <Th>From</Th>
                    <Th className="text-right">Old</Th>
                    <Th className="text-right">New</Th>
                    <Th className="text-right">Δ</Th>
                    <Th>Status</Th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <Tr key={r.gradeId} data-testid="rescore-row">
                      <Td>{r.studentName}</Td>
                      <Td className="text-ink-2">{r.graderName}</Td>
                      <Td className="font-mono text-xs text-ink-2">v{r.fromVersion}</Td>
                      <Td className="text-right font-mono">{fmt(r.oldPoints)}</Td>
                      <Td className="text-right font-mono">{fmt(r.newPoints)}</Td>
                      <Td className={cn("text-right font-mono", (r.delta ?? 0) < 0 && "text-fail", (r.delta ?? 0) > 0 && "text-pass")}>{signed(r.delta)}</Td>
                      <Td className="text-xs">
                        {r.status === "needs_regrade" ? (
                          <span className="text-warn" title={r.problems.join("\n")}>
                            Needs regrade — {r.problems[0]}
                            {r.problems.length > 1 ? ` (+${r.problems.length - 1})` : ""}
                          </span>
                        ) : r.status === "ok" ? (
                          "Score changes"
                        ) : (
                          <span className="text-ink-3">Same score</span>
                        )}
                      </Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            )}
          </div>
        )}
        {state && "preview" in state && state.preview.accepted > 0 && (
          <p className="text-xs text-ink-2" data-testid="rescore-accepted">
            {state.preview.accepted} grade{state.preview.accepted === 1 ? " was" : "s were"} accepted by the reviewer on {state.preview.accepted === 1 ? "its" : "their"} own version and{" "}
            {state.preview.accepted === 1 ? "stays" : "stay"} as {state.preview.accepted === 1 ? "it is" : "they are"}.
          </p>
        )}
        {result && (
          <p role="status" className="text-xs text-ink-2" data-testid="rescore-result">
            {result}
          </p>
        )}
        <DialogFooter>
          <Button onClick={apply} disabled={pending || applicable === 0} data-testid="rescore-apply">
            {pending && <LoaderCircle className="animate-spin" aria-hidden />} Apply to {applicable} grade{applicable === 1 ? "" : "s"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
