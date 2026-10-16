"use client";

import { useMemo, useState } from "react";
import { Table, Td, Th, Tr } from "@/components/data/DataTable";
import { MeetingChip } from "@/components/status/MeetingChip";
import { type Status, StatusChip } from "@/components/status/StatusChip";
import type { MeetingMark } from "@/lib/meetings/mark-view";
import { cn } from "@/lib/utils";
import { PublishApply, PublishRetry, type PublishState } from "./PublishApply";

type Action = (prev: PublishState, fd: FormData) => Promise<PublishState>;

/** One preview row, serialisable for the client (S46, Review → Publish). */
export interface PublishRowView {
  studentId: number;
  name: string;
  code: string | null;
  score: string;
  /** The final score as sent (null without a grade): the server refuses to send a different one. */
  rawScore: number | null;
  maxGrade: number | null;
  feedback: string;
  chip: { status: Status; label: string };
  detail: string | null;
  lastError: string | null;
  lastPublished: string | null;
  graderName: string | null;
  meeting: MeetingMark | null;
  /** Ready or changed since published: Publish would send it. */
  sendable: boolean;
  /** Would go out (or is held for it) without an attended TA meeting, or with one rated below the minimum: flagged red. */
  flagged: boolean;
}

/**
 * The approved students of one task with a checkbox each: every sendable row starts selected, the reviewer unticks
 * whoever should wait, and Publish sends exactly the ticked ones. A student without an attended TA meeting for the
 * task is flagged red; with "Only students who attended" on, the server already holds them (not sendable).
 */
export function PublishTable({
  taskId,
  rows,
  mode,
  adjust,
  workflow,
  canApply,
  account,
  action,
}: {
  taskId: number;
  rows: PublishRowView[];
  mode: "apply" | "dry_run";
  adjust: boolean;
  workflow: boolean;
  canApply: boolean;
  account?: string;
  action: Action;
}) {
  const sendable = useMemo(() => rows.filter((r) => r.sendable).map((r) => r.studentId), [rows]);
  const [picked, setPicked] = useState<ReadonlySet<number>>(() => new Set(sendable));
  // a row that stopped being sendable (published, held) drops out of the selection
  const selected = sendable.filter((id) => picked.has(id));
  const all = sendable.length > 0 && selected.length === sendable.length;
  const some = selected.length > 0 && !all;
  const toggle = (id: number) => setPicked((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set([...s, id])));
  const expected = useMemo(() => new Map(rows.flatMap((r) => (r.rawScore === null ? [] : [[r.studentId, r.rawScore] as const]))), [rows]);
  const withoutMeeting = rows.filter((r) => selected.includes(r.studentId) && r.flagged).length;
  const flagged = rows.filter((r) => r.flagged).length;

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <PublishApply
          taskId={taskId}
          mode={mode}
          sendable={sendable.length}
          adjust={adjust}
          workflow={workflow}
          disabled={!canApply}
          action={action}
          selected={selected}
          expected={expected}
          account={account}
          withoutMeeting={withoutMeeting}
        />
        <p className="text-xs text-ink-2" data-testid="publish-selection">
          {selected.length} of {sendable.length} selected
          {flagged > 0 && <span className="text-fail"> · {flagged} without a TA meeting or below the minimum rating (flagged red)</span>}
        </p>
      </div>
      <div className="-mx-5 border-t border-rule bg-surface">
        <Table aria-label="Publish preview">
          <thead>
            <tr>
              <Th className="w-9 pl-5">
                <input
                  type="checkbox"
                  aria-label="Select every student ready to publish"
                  data-testid="publish-select-all"
                  className="size-4 accent-[var(--accent)]"
                  checked={all}
                  ref={(el) => {
                    if (el) el.indeterminate = some;
                  }}
                  disabled={!canApply || sendable.length === 0}
                  onChange={() => setPicked(new Set(all ? [] : sendable))}
                />
              </Th>
              <Th>Student</Th>
              <Th className="text-right">Final score</Th>
              <Th>TA meeting</Th>
              <Th>Status</Th>
              <Th>Grader</Th>
              <Th>Comment to student</Th>
              <Th>Last published</Th>
              <Th className="text-right">
                <span className="sr-only">Actions</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <Td colSpan={9} className="h-16 text-ink-3">
                  No submissions or grades yet.
                </Td>
              </tr>
            )}
            {rows.map((r) => {
              const red = r.flagged;
              return (
                <Tr
                  key={r.studentId}
                  data-testid="publish-row"
                  data-student={r.name}
                  data-flagged={red ? "true" : undefined}
                  className={cn(red && "bg-fail-bg/40 shadow-[inset_3px_0_0_var(--status-fail)]")}
                >
                  <Td className="pl-5">
                    <input
                      type="checkbox"
                      aria-label={`Publish ${r.name}`}
                      data-testid="publish-select"
                      className="size-4 accent-[var(--accent)]"
                      checked={r.sendable && picked.has(r.studentId)}
                      disabled={!canApply || !r.sendable}
                      onChange={() => toggle(r.studentId)}
                    />
                  </Td>
                  <Td className="font-medium whitespace-nowrap">
                    {r.name} <span className="font-mono text-xs font-normal text-ink-3">{r.code}</span>
                  </Td>
                  <Td className="text-right font-mono" data-testid="publish-score">
                    {r.score}
                    {r.maxGrade !== null && r.score !== "—" && <span className="text-ink-3"> / {r.maxGrade}</span>}
                  </Td>
                  <Td data-testid="publish-meeting">
                    <MeetingChip mark={r.meeting} variant={red ? "alarm" : "chip"} />
                  </Td>
                  <Td>
                    <span className="inline-flex flex-wrap items-center gap-1.5">
                      <span data-testid="publish-status">
                        <StatusChip status={r.chip.status} label={r.chip.label} />
                      </span>
                      {r.detail && (
                        <span className="max-w-56 truncate text-xs text-ink-3" title={r.detail}>
                          {r.detail}
                        </span>
                      )}
                      {r.lastError && (
                        <span data-testid="publish-error" className="max-w-64 truncate text-xs text-danger" title={r.lastError}>
                          Last attempt failed: {r.lastError}
                        </span>
                      )}
                    </span>
                  </Td>
                  <Td className="text-xs whitespace-nowrap text-ink-2">{r.graderName ?? "—"}</Td>
                  <Td className="max-w-xs truncate text-xs text-ink-2" title={r.feedback}>
                    {r.feedback ? r.feedback.replace(/\s*\n\s*/g, " ⏎ ") : "—"}
                  </Td>
                  <Td className="text-xs whitespace-nowrap text-ink-2">{r.lastPublished ?? "—"}</Td>
                  <Td className="text-right">
                    {r.lastError && canApply && r.sendable && mode === "apply" && <PublishRetry taskId={taskId} studentId={r.studentId} adjust={adjust} action={action} />}
                  </Td>
                </Tr>
              );
            })}
          </tbody>
        </Table>
      </div>
    </>
  );
}
