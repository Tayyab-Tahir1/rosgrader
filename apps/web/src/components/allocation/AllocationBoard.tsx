"use client";

import { ArrowRightLeft, Clock, Hand, UserMinus, UserPlus } from "lucide-react";
import { useState } from "react";
import { Table, Th } from "@/components/data/DataTable";
import { StatusChip } from "@/components/status/StatusChip";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ReassignDialog, type ReassignTarget } from "./ReassignDialog";
import { RotationCard } from "./RotationCard";
import type { BoardGraderView, BoardRowView, PoolEntryView, ReassignState } from "./types";
import { ImportedChip } from "@/components/status/ImportedChip";
import { rotationLevel, rotationSentence } from "@/lib/allocation/rotation-level";

const STATE = {
  "to-do": { status: "submitted", label: "To do" },
  "in-progress": { status: "in-progress", label: "In progress" },
  graded: { status: "graded", label: "Graded" },
} as const;

/** Per-grader load vs fair share; under-loaded graders are highlighted with "can take N". */
export function GraderLoads({ graders }: { graders: BoardGraderView[] }) {
  return (
    <ul className="flex flex-wrap border-t border-rule bg-surface" aria-label="Load per grader">
      {graders.map((g) => {
        const under = g.target - g.load;
        return (
          <li
            key={g.id}
            data-testid="grader-load"
            data-under={under > 0 ? "true" : undefined}
            className={cn(
              "min-w-44 flex-1 border-r border-b border-rule bg-surface px-4 py-2.5",
              under > 0 && "bg-[color-mix(in_srgb,var(--status-pass-bg)_55%,var(--surface))]",
            )}
          >
            <div className="flex items-baseline justify-between gap-2">
              <span className="truncate text-[0.8125rem] font-medium">
                {g.name}
                {g.isMe && <span className="text-ink-3"> (you)</span>}
              </span>
              {g.isAdmin && <span className="text-[0.6875rem] text-ink-3">admin</span>}
            </div>
            <div className="mt-1.5 flex h-1.5 bg-sunken" aria-hidden>
              <span className="bg-graded" style={{ width: `${g.target ? Math.min(100, (g.graded / Math.max(g.target, g.load)) * 100) : 0}%` }} />
              <span className="bg-ink-3/40" style={{ width: `${g.target ? Math.min(100, ((g.load - g.graded) / Math.max(g.target, g.load)) * 100) : 0}%` }} />
            </div>
            <p className="mt-1 font-mono text-xs text-ink-2 tabular-nums">
              {g.load} of fair {g.target} · {g.graded} graded
              {under > 0 && <span className="font-medium text-pass"> · can take {under}</span>}
              {under < 0 && <span className="text-warn"> · {-under} over</span>}
            </p>
          </li>
        );
      })}
    </ul>
  );
}

export function AllocationBoard({
  taskId,
  graders,
  rows,
  pool,
  readOnly,
  distributed,
  reassignAction,
}: {
  taskId: number;
  graders: BoardGraderView[];
  rows: BoardRowView[];
  pool: PoolEntryView[];
  readOnly: boolean;
  /** Before the first Distribute the pool is simply "everyone eligible" — summarised, not listed. */
  distributed: boolean;
  reassignAction: (prev: ReassignState, fd: FormData) => Promise<ReassignState>;
}) {
  const [target, setTarget] = useState<ReassignTarget | null>(null);

  return (
    <>
      <section aria-labelledby="pool-title" className="px-5 py-4">
        <h2 id="pool-title" className="flex items-center gap-2 text-sm font-semibold">
          <Hand className="size-4 text-ink-3" aria-hidden /> Unassigned pool
          <span className="font-mono text-xs font-normal text-ink-3">{pool.length}</span>
        </h2>
        {pool.length === 0 ? (
          <p className="mt-1 text-[0.8125rem] text-ink-2">Nobody is waiting for a grader.</p>
        ) : !distributed ? (
          <p className="mt-1 text-[0.8125rem] text-ink-2">
            {pool.length} eligible student{pool.length > 1 ? "s are" : " is"} waiting for the first “Distribute” (preview first, nothing changes until
            you apply).
          </p>
        ) : (
          <ul className="mt-2 grid gap-1.5 lg:grid-cols-2" data-testid="unassigned-pool">
            {pool.map((p) => (
              <li
                key={p.studentId}
                data-testid="pool-entry"
                className={cn(
                  "flex flex-wrap items-center gap-2 rounded-[var(--panel-radius)] border bg-surface px-3 py-2",
                  p.kind !== "new" ? "border-warn/50 shadow-[inset_3px_0_0_var(--status-warn)]" : "border-rule",
                )}
              >
                <span className="min-w-0 flex-1">
                  <span className="text-[0.8125rem] font-medium">{p.name}</span>{" "}
                  <span className="font-mono text-xs text-ink-3">{p.code}</span>
                  {p.badge ? (
                    <span className="mt-0.5 flex items-center gap-1 text-xs text-warn" data-testid="drop-badge">
                      <UserMinus className="size-3.5 shrink-0" aria-hidden /> {p.badge}
                    </span>
                  ) : (
                    <span className="mt-0.5 block text-xs text-ink-3">Newly eligible — “Distribute new” or assign by hand</span>
                  )}
                </span>
                {p.late && <StatusChip status="late" />}
                {!readOnly && (
                  <span className="flex gap-1">
                    <Button
                      size="xs"
                      variant="outline"
                      aria-label={`Reassign ${p.name}`}
                      onClick={() => setTarget({ studentId: p.studentId, name: p.name, currentGraderId: null, droppedBy: p.droppedBy, rotation: p.rotation })}
                    >
                      <ArrowRightLeft aria-hidden /> Reassign
                    </Button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="border-t border-rule bg-surface">
        <Table aria-label="Allocation board" className="text-xs">
          <thead>
            <tr>
              <Th className="sticky left-0 z-10 min-w-40">Student</Th>
              <Th>Code</Th>
              <Th>Status</Th>
              {graders.map((g) => (
                <Th key={g.id} className="min-w-24 border-l border-rule text-center" title={g.name}>
                  <span className="block">{g.initials}</span>
                  <span className="block font-mono text-[0.625rem] font-normal text-ink-3">
                    {g.load}/{g.target}
                  </span>
                </Th>
              ))}
              <Th className="w-24">
                <span className="sr-only">Actions</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.studentId} className="hover:bg-sunken/60" data-testid="board-row" data-student={r.name}>
                <td className="sticky left-0 z-10 h-[var(--row-h-dense)] border-b border-rule bg-surface pr-3 pl-5 text-[0.8125rem] font-medium whitespace-nowrap">
                  {r.name}
                  {r.late && <Clock className="ml-1.5 inline size-3 text-late" aria-label="late" />}
                  {r.nothingSubmitted && <StatusChip status="missing" label="Nothing submitted" className="ml-1.5" />}
                </td>
                <td className="border-b border-rule px-3 font-mono text-ink-2">{r.code}</td>
                <td className="border-b border-rule px-3">
                  {r.gradedOnSheet ? (
                    <ImportedChip
                      view={{ label: "Already graded outside the app", title: "Graded on the responses sheet or marked done in the grading workbook (imported) — no need to grade it again here", resubmitted: false }}
                    />
                  ) : (
                    <StatusChip status={STATE[r.state].status} label={STATE[r.state].label} />
                  )}
                </td>
                {graders.map((g) => {
                  const assigned = r.graderId === g.id;
                  const label = r.rotation.labels[g.id];
                  return (
                    <td
                      key={g.id}
                      data-testid={assigned ? "assigned-cell" : undefined}
                      className={cn(
                        "h-[var(--row-h-dense)] border-b border-l border-rule px-2 text-center",
                        assigned && "bg-accent-soft/40",
                        assigned && label && "bg-rotation-row shadow-[inset_3px_0_0_var(--status-rotation-bar)]",
                      )}
                    >
                      <span className="inline-flex items-center gap-1">
                        {assigned && (
                          <span className="inline-block size-2.5 rounded-full bg-accent" role="img" aria-label={`Assigned to ${g.name}`} />
                        )}
                        {label && (
                          <RotationCard
                            label={`${r.rotation.assigned[g.id] ? "Assigned" : "Graded"} in ${label}`}
                            level={rotationLevel(r.rotation.pairs[g.id] ?? 0) ?? "light"}
                            heading={rotationSentence(r.name, g.name, "before", r.rotation.assigned[g.id] ?? false)}
                            mine={r.rotation.byGrader[g.id] ?? []}
                            others={Object.entries(r.rotation.byGrader)
                              .filter(([id]) => Number(id) !== g.id)
                              .flatMap(([, list]) => list)}
                            compact={!assigned}
                            testId={assigned ? "board-rotation-chip" : undefined}
                          />
                        )}
                      </span>
                    </td>
                  );
                })}
                <td className="border-b border-rule px-3 text-right">
                  {!readOnly && r.state !== "graded" && (
                    <Button
                      size="xs"
                      variant="ghost"
                      aria-label={`Reassign ${r.name}`}
                      onClick={() => setTarget({ studentId: r.studentId, name: r.name, currentGraderId: r.graderId, droppedBy: null, rotation: r.rotation })}
                    >
                      <UserPlus aria-hidden /> Move
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
      <ReassignDialog
        key={target?.studentId ?? "none"}
        taskId={taskId}
        target={target}
        graders={graders}
        action={reassignAction}
        onClose={() => setTarget(null)}
      />
    </>
  );
}
