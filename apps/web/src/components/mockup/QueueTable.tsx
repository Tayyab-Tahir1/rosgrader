"use client";

import { ChevronRight, History, ScanSearch } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Table, Td, Th } from "@/components/data/DataTable";
import { CheckMeter } from "@/components/status/CheckMeter";
import { StatusChip } from "@/components/status/StatusChip";
import { cn } from "@/lib/utils";
import type { QueueRow } from "@/mock/queue";

const STATE_CHIP = {
  "to-do": { status: "submitted", label: "To do" },
  "in-progress": { status: "in-progress", label: "In progress" },
  graded: { status: "graded", label: "Graded" },
} as const;

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
}

/** Grader queue with j/k (or arrow) row movement and Enter to open the selected student. */
export function QueueTable({ rows }: { rows: (QueueRow & { href: string })[] }) {
  const router = useRouter();
  const [selected, setSelected] = useState(0);
  const rowRefs = useRef<(HTMLTableRowElement | null)[]>([]);
  const hrefs = rows.map((r) => r.href);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "j" || e.key === "ArrowDown") setSelected((i) => Math.min(rows.length - 1, i + 1));
      else if (e.key === "k" || e.key === "ArrowUp") setSelected((i) => Math.max(0, i - 1));
      else if (e.key === "Enter" && !(e.target instanceof HTMLAnchorElement)) router.push(hrefs[selected]);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [rows.length, hrefs, selected, router]);

  useEffect(() => {
    rowRefs.current[selected]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selected]);

  return (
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
          <Th className="w-8">
            <span className="sr-only">Open</span>
          </Th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, i) => {
          const chip = STATE_CHIP[row.state];
          const active = i === selected;
          return (
            <tr
              key={row.studentId}
              ref={(el) => {
                rowRefs.current[i] = el;
              }}
              aria-selected={active}
              data-testid="queue-row"
              onMouseEnter={() => setSelected(i)}
              className={cn("group cursor-pointer transition-colors", active ? "bg-accent-soft/50 shadow-[inset_2px_0_0_var(--accent)]" : "hover:bg-sunken/60")}
              onClick={() => router.push(hrefs[i])}
            >
              <Td className="font-mono text-xs text-ink-3">{String(i + 1).padStart(2, "0")}</Td>
              <Td className="font-medium whitespace-nowrap">
                <Link href={hrefs[i]} className="outline-none hover:underline focus-visible:underline" onFocus={() => setSelected(i)}>
                  {row.name}
                </Link>
              </Td>
              <Td className="font-mono text-xs">{row.code}</Td>
              <Td className="whitespace-nowrap text-ink-2">{row.submittedAt}</Td>
              <Td>
                <span className="flex gap-1">
                  {row.late && <StatusChip status="late" label={`Late ${row.late}`} />}
                  {row.extension && <StatusChip status="extension" label={`Ext. ${row.extension}`} />}
                </span>
              </Td>
              <Td>
                {row.checks ? (
                  <CheckMeter counts={row.checks} />
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-xs text-ink-3">
                    <ScanSearch className="size-3.5" aria-hidden /> Runs when you open
                  </span>
                )}
              </Td>
              <Td>
                {row.gradedBefore && (
                  <span className="inline-flex items-center gap-1 text-xs whitespace-nowrap text-warn" title={`You graded this student in ${row.gradedBefore}`}>
                    <History className="size-3.5" aria-hidden /> You, {row.gradedBefore}
                  </span>
                )}
              </Td>
              <Td>
                <StatusChip status={chip.status} label={chip.label} />
              </Td>
              <Td className="text-right font-mono text-xs">{row.points ?? "—"}</Td>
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
