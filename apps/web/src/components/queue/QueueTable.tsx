"use client";

import { ChevronRight, ScanSearch, UserMinus, Users } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { RotationCard, type RotationEntryView } from "@/components/allocation/RotationCard";
import { Table, Td, Th } from "@/components/data/DataTable";
import { type CheckCounts, CheckMeter } from "@/components/status/CheckMeter";
import { CopyGroupChip } from "@/components/similarity/CopyChip";
import { StatusChip } from "@/components/status/StatusChip";
import { cn } from "@/lib/utils";
import { type DropActionState, DropDialog } from "./DropDialog";
import { RotationConfirmDialog } from "./RotationConfirmDialog";
import { ImportedChip, type ImportedView, ResubmittedChip } from "@/components/status/ImportedChip";
import { type RotationLevel, rotationSentence } from "@/lib/allocation/rotation-level";

export interface QueueRowView {
  studentId: number;
  name: string;
  code: string | null;
  submittedAt: string;
  late: string | null;
  extension: string | null;
  /** S52: nothing handed in — nothing to grade (drop it). */
  nothingSubmitted?: boolean;
  state: "to-do" | "in-progress" | "graded";
  points: string;
  checks: CheckCounts | null;
  similarity: { label: string; shortLabel: string; strong: boolean; title: string } | null;
  /** The student is in a group of students with matching code. */
  copyGroup: { size: number; members: string[]; strong: boolean } | null;
  rotationLabel: string | null;
  rotationShort: string | null;
  /** S27: how recent the viewer's repeat is (null without one). */
  rotationLevel?: RotationLevel | null;
  /** S46: the viewer's closest pair is an earlier allocation not graded yet ("assigned to you", not "you graded"). */
  rotationAssigned?: boolean;
  mine: RotationEntryView[];
  others: RotationEntryView[];
  /** Opening asks for confirmation first (graded before, not yet confirmed). */
  needsConfirm: boolean;
  canDrop: boolean;
  /** Graded in safe mode. */
  testGrade?: boolean;
  /** Admin-review state of the grade (graded rows only). */
  review: { kind: "submitted" | "returned" | "approved" | "published"; note: string | null; editedBy: string | null; changed: boolean } | null;
  /** S27: an imported responses-sheet grading (no app grade): graded unless resubmitted after it. */
  imported?: ImportedView | null;
  href: string;
}

const REVIEW_CHIP = {
  submitted: { status: "submitted", label: "Submitted" },
  returned: { status: "warn", label: "Returned" },
  approved: { status: "graded", label: "Approved" },
  published: { status: "pass", label: "Published" },
} as const;

const STATE_CHIP = {
  "to-do": { status: "submitted", label: "To do" },
  "in-progress": { status: "in-progress", label: "In progress" },
  graded: { status: "graded", label: "Graded" },
} as const;

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
}

/**
 * The grader's queue: j/k (or arrows) move, Enter opens. Students this grader graded before carry an amber
 * accent bar + tint + chip (hover card), and opening them asks for confirmation before anything loads.
 */
export function QueueTable({
  taskId,
  rows,
  confirmAction,
  dropAction,
}: {
  taskId: number;
  rows: QueueRowView[];
  confirmAction: (formData: FormData) => Promise<void>;
  dropAction: (prev: DropActionState, formData: FormData) => Promise<DropActionState>;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState(0);
  const [confirming, setConfirming] = useState<QueueRowView | null>(null);
  const [dropping, setDropping] = useState<QueueRowView | null>(null);
  const rowRefs = useRef<(HTMLTableRowElement | null)[]>([]);

  const open = (row: QueueRowView) => {
    if (row.needsConfirm) setConfirming(row);
    else router.push(row.href);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (confirming || dropping || isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector("[role=dialog], [data-radix-popper-content-wrapper]")) return;
      if (e.key === "j" || e.key === "ArrowDown") setSelected((i) => Math.min(rows.length - 1, i + 1));
      else if (e.key === "k" || e.key === "ArrowUp") setSelected((i) => Math.max(0, i - 1));
      else if (e.key === "Enter" && rows[selected] && !(e.target instanceof HTMLAnchorElement || e.target instanceof HTMLButtonElement)) open(rows[selected]);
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
    <>
      <Table aria-label="Students to grade" aria-rowcount={rows.length}>
        <thead>
          <tr>
            <Th className="w-10">#</Th>
            <Th>Student</Th>
            <Th>Code</Th>
            <Th>Submitted</Th>
            <Th>Flags</Th>
            <Th>Auto-check</Th>
            <Th>History</Th>
            <Th>Status</Th>
            <Th className="text-right">Points</Th>
            <Th className="w-16">
              <span className="sr-only">Actions</span>
            </Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => {
            const chip = STATE_CHIP[row.state];
            const active = i === selected;
            const rotation = row.mine.length > 0;
            return (
              <tr
                key={row.studentId}
                ref={(el) => {
                  rowRefs.current[i] = el;
                }}
                aria-selected={active}
                data-testid="queue-row"
                data-rotation={rotation ? "true" : undefined}
                data-student={row.name}
                onMouseEnter={() => setSelected(i)}
                onClick={() => open(row)}
                className={cn(
                  "group cursor-pointer transition-colors",
                  rotation && !active && "bg-rotation-row hover:bg-[color-mix(in_srgb,var(--status-rotation-row)_70%,var(--sunken))]",
                  rotation && active && "bg-[color-mix(in_srgb,var(--accent-soft)_45%,var(--status-rotation-row))]",
                  !rotation && (active ? "bg-accent-soft/50" : "hover:bg-sunken/60"),
                )}
              >
                <Td
                  className={cn(
                    "font-mono text-xs text-ink-3",
                    rotation && active && "shadow-[inset_4px_0_0_var(--status-rotation-bar),inset_6px_0_0_var(--accent)]",
                    rotation && !active && "shadow-[inset_4px_0_0_var(--status-rotation-bar)]",
                    !rotation && active && "shadow-[inset_2px_0_0_var(--accent)]",
                  )}
                >
                  {String(i + 1).padStart(2, "0")}
                </Td>
                <Td className="font-medium whitespace-nowrap">
                  <Link
                    href={row.href}
                    className="outline-none hover:underline focus-visible:underline"
                    onFocus={() => setSelected(i)}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (row.needsConfirm) {
                        e.preventDefault();
                        setConfirming(row);
                      }
                    }}
                  >
                    {row.name}
                  </Link>
                </Td>
                <Td className="font-mono text-xs">{row.code ?? "—"}</Td>
                <Td className="whitespace-nowrap text-ink-2">{row.submittedAt}</Td>
                <Td>
                  <span className="flex flex-wrap gap-1">
                    {row.late && <StatusChip status="late" label={`Late ${row.late}`} />}
                    {row.extension && <StatusChip status="extension" label={`Ext. ${row.extension}`} />}
                    {row.nothingSubmitted && <StatusChip status="missing" label="Nothing submitted" />}
                    {row.copyGroup && <CopyGroupChip size={row.copyGroup.size} members={row.copyGroup.members} strong={row.copyGroup.strong} />}
                    {row.similarity && (
                      <span title={row.similarity.title} data-testid="similarity-chip">
                        <StatusChip status={row.similarity.strong ? "fail" : "warn"} label={row.similarity.label} className="max-xl:hidden" />
                        <StatusChip status={row.similarity.strong ? "fail" : "warn"} label={row.similarity.shortLabel} className="xl:hidden" />
                      </span>
                    )}
                  </span>
                </Td>
                <Td>
                  {row.checks ? (
                    <CheckMeter counts={row.checks} />
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-xs whitespace-nowrap text-ink-3">
                      <ScanSearch className="size-3.5" aria-hidden /> Runs when you open
                    </span>
                  )}
                </Td>
                <Td>
                  {row.rotationLabel ? (
                    <RotationCard
                      label={row.rotationLabel}
                      shortLabel={row.rotationShort ?? undefined}
                      heading={rotationSentence(row.name, null, "before", row.rotationAssigned ?? false)}
                      mine={row.mine}
                      others={row.others}
                      testId="rotation-chip"
                      level={row.rotationLevel ?? "medium"}
                    />
                  ) : row.others.length > 0 ? (
                    <span className="inline-flex items-center gap-1 text-xs whitespace-nowrap text-ink-3" title={row.others.map((o) => `${o.taskTitle} · ${o.graderName}`).join(", ")}>
                      <Users className="size-3.5" aria-hidden /> {row.others.length} other{row.others.length > 1 ? "s" : ""}
                    </span>
                  ) : null}
                </Td>
                <Td>
                  <span className="inline-flex flex-wrap items-center gap-1">
                    {row.review ? (
                      <span data-testid="review-chip" data-review={row.review.kind} title={row.review.kind === "submitted" ? "Waiting for the reviewing admin" : (row.review.note ?? undefined)}>
                        <StatusChip status={REVIEW_CHIP[row.review.kind].status} label={REVIEW_CHIP[row.review.kind].label} />
                      </span>
                    ) : row.imported && !row.imported.resubmitted ? (
                      <ImportedChip view={row.imported} />
                    ) : (
                      <StatusChip status={chip.status} label={chip.label} />
                    )}
                    {row.imported?.resubmitted && <ResubmittedChip title={row.imported.title} />}
                    {row.review?.editedBy && (
                      <span data-testid="edited-chip" title={row.review.note ?? undefined} className="inline-flex h-[var(--chip-h)] items-center rounded-[var(--chip-radius)] border border-rule-strong px-1.5 text-xs text-ink-2">
                        Edited by {row.review.editedBy}
                      </span>
                    )}
                    {row.testGrade && (
                      <span data-testid="test-grade-chip" title="Saved in safe mode — never published to Moodle or a real sheet" className="inline-flex h-[var(--chip-h)] items-center rounded-[var(--chip-radius)] border border-warn/40 bg-warn-bg px-1.5 text-xs text-warn">
                        Test grade
                      </span>
                    )}
                  </span>
                </Td>
                <Td className="text-right font-mono text-xs" data-testid="queue-points">
                  {row.points}
                </Td>
                <Td>
                  <span className="flex items-center justify-end gap-1">
                    {row.canDrop && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDropping(row);
                        }}
                        onKeyDown={(e) => e.stopPropagation()}
                        className="inline-flex size-7 items-center justify-center rounded-[var(--p-radius-1)] text-ink-3 transition-colors hover:bg-sunken hover:text-ink"
                        aria-label={`Drop ${row.name}`}
                        title="Drop from my list"
                      >
                        <UserMinus className="size-4" aria-hidden />
                      </button>
                    )}
                    <ChevronRight className={cn("size-4 text-ink-3 transition-opacity", active ? "opacity-100" : "opacity-0")} aria-hidden />
                  </span>
                </Td>
              </tr>
            );
          })}
        </tbody>
      </Table>
      <RotationConfirmDialog taskId={taskId} row={confirming} action={confirmAction} onClose={() => setConfirming(null)} />
      <DropDialog key={dropping?.studentId ?? "none"} taskId={taskId} row={dropping} action={dropAction} onClose={() => setDropping(null)} />
    </>
  );
}
