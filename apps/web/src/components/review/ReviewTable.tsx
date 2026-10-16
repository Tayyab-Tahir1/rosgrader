"use client";

import { ChevronRight, History, UserRound } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Table, Td, Th } from "@/components/data/DataTable";
import { CopyGroupChip } from "@/components/similarity/CopyChip";
import { MeetingChip } from "@/components/status/MeetingChip";
import { StatusChip } from "@/components/status/StatusChip";
import type { MeetingMark } from "@/lib/meetings/mark-view";
import { cn } from "@/lib/utils";

export interface ReviewRowView {
  gradeId: number;
  href: string;
  studentName: string;
  studentCode: string | null;
  graderName: string;
  ownGrade: boolean;
  score: string;
  counts: { autoKept: number; edited: number; manual: number } | null;
  similarity: { label: string; strong: boolean } | null;
  /** The student is in a group of students with matching code. */
  copyGroup: { size: number; members: string[]; strong: boolean } | null;
  rotation: boolean;
  testGrade: boolean;
  submittedAt: string;
  taskTitle: string;
  /** S46: the student's TA meeting for this task (null: none logged). */
  meeting: MeetingMark | null;
  /** With "Only students who attended" on, Publish would hold this student (no meeting, or rated below the minimum). */
  meetingFlagged: boolean;
  /** Tab-specific detail: the return note, who edited, what changed. */
  detail: string | null;
}

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
}

/** The reviewer's list: j/k (or arrows) move, Enter opens the grade in the review workspace. */
export function ReviewTable({ rows, showTask }: { rows: ReviewRowView[]; showTask: boolean }) {
  const router = useRouter();
  const [selected, setSelected] = useState(0);
  const rowRefs = useRef<(HTMLTableRowElement | null)[]>([]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector("[role=dialog], [data-radix-popper-content-wrapper]")) return;
      if (e.key === "j" || e.key === "ArrowDown") setSelected((i) => Math.min(rows.length - 1, i + 1));
      else if (e.key === "k" || e.key === "ArrowUp") setSelected((i) => Math.max(0, i - 1));
      else if (e.key === "Enter" && rows[selected] && !(e.target instanceof HTMLAnchorElement || e.target instanceof HTMLButtonElement)) router.push(rows[selected].href);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    rowRefs.current[selected]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selected]);

  return (
    <Table aria-label="Grades to review" aria-rowcount={rows.length}>
      <thead>
        <tr>
          <Th>Student</Th>
          {showTask && <Th>Task</Th>}
          <Th>Grader</Th>
          <Th className="text-right">Score</Th>
          <Th title="Rows the grader kept from the checker · edited · answered manually">Auto / edited / manual</Th>
          <Th title="The student's TA meeting logged for this task">TA meeting</Th>
          <Th>Flags</Th>
          <Th>Submitted</Th>
          <Th>Note</Th>
          <Th className="w-8">
            <span className="sr-only">Open</span>
          </Th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, i) => {
          const active = i === selected;
          return (
            <tr
              key={row.gradeId}
              ref={(el) => {
                rowRefs.current[i] = el;
              }}
              aria-selected={active}
              data-testid="review-row"
              data-student={row.studentName}
              onMouseEnter={() => setSelected(i)}
              onClick={() => router.push(row.href)}
              className={cn("cursor-pointer transition-colors", active ? "bg-accent-soft/50" : "hover:bg-sunken/60")}
            >
              <Td className={cn("whitespace-nowrap", active && "shadow-[inset_2px_0_0_var(--accent)]")}>
                <Link href={row.href} onClick={(e) => e.stopPropagation()} onFocus={() => setSelected(i)} className="font-medium outline-none hover:underline focus-visible:underline">
                  {row.studentName}
                </Link>{" "}
                <span className="font-mono text-xs text-ink-3">{row.studentCode ?? "no code"}</span>
              </Td>
              {showTask && <Td className="whitespace-nowrap text-ink-2">{row.taskTitle}</Td>}
              <Td className="whitespace-nowrap">
                {row.graderName}
                {row.ownGrade && (
                  <span data-testid="own-grade-chip" title="You graded this one yourself" className="ml-1.5 inline-flex h-[var(--chip-h)] items-center gap-1 rounded-[var(--chip-radius)] border border-rule-strong px-1.5 text-xs text-ink-2">
                    <UserRound className="size-3" aria-hidden /> own grade
                  </span>
                )}
              </Td>
              <Td className="text-right font-mono text-xs" data-testid="review-score">
                {row.score}
              </Td>
              <Td className="font-mono text-xs whitespace-nowrap text-ink-2">{row.counts ? `${row.counts.autoKept} / ${row.counts.edited} / ${row.counts.manual}` : "—"}</Td>
              <Td>
                <MeetingChip mark={row.meeting} variant={row.meetingFlagged ? "alarm" : "chip"} />
              </Td>
              <Td>
                <span className="flex flex-wrap gap-1">
                  {row.copyGroup && <CopyGroupChip size={row.copyGroup.size} members={row.copyGroup.members} strong={row.copyGroup.strong} />}
                  {row.similarity && (
                    <span data-testid="similarity-chip">
                      <StatusChip status={row.similarity.strong ? "fail" : "warn"} label={row.similarity.label} />
                    </span>
                  )}
                  {row.rotation && (
                    <span data-testid="rotation-chip" title="The grader confirmed a rotation override" className="inline-flex h-[var(--chip-h)] items-center gap-1 rounded-[var(--chip-radius)] border border-rotation-bar/60 bg-rotation-row px-1.5 text-xs text-rotation">
                      <History className="size-3" aria-hidden /> rotation
                    </span>
                  )}
                  {row.testGrade && (
                    <span data-testid="test-grade-chip" title="Saved in safe mode — never published" className="inline-flex h-[var(--chip-h)] items-center rounded-[var(--chip-radius)] border border-warn/40 bg-warn-bg px-1.5 text-xs text-warn">
                      Test grade
                    </span>
                  )}
                </span>
              </Td>
              <Td className="whitespace-nowrap text-ink-2">{row.submittedAt}</Td>
              <Td className="max-w-64 text-xs text-ink-2" title={row.detail ?? undefined}>
                <span className="block truncate">{row.detail ?? "—"}</span>
              </Td>
              <Td>
                <ChevronRight className={cn("size-4 text-ink-3 transition-opacity", active ? "opacity-100" : "opacity-0")} aria-hidden />
              </Td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}
