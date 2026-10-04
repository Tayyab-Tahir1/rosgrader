"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { Fragment, useState } from "react";
import { Td, Tr } from "@/components/data/DataTable";
import type { PastGradingRow } from "@/lib/history/responses/past-summary";
import type { PastGradingDetail } from "@/lib/history/responses/details";
import { cn } from "@/lib/utils";
import { fmtGrade } from "./format";

/** A table row as the page hands it over: the date already formatted, the link only when the review page would open. */
export type HistoryItem = PastGradingRow & {
  whenText: string;
  /** The student's review page, or null when the viewer could not open it (not allocated to them any more). */
  href: string | null;
  /** The comment to the student and the answers: only on rows the viewer may read (their own; admins any). */
  detail: PastGradingDetail | null;
};

const SOURCE: Record<PastGradingRow["source"], string> = { upload: "Imported file", sheet: "Google Sheet" };

function Detail({ id, detail, colSpan }: { id: string; detail: PastGradingDetail; colSpan: number }) {
  const answers = Object.entries(detail.answers);
  return (
    <tr id={id} className="bg-sunken/60">
      <td colSpan={colSpan} className="border-b border-rule px-5 py-3 text-[0.8125rem]">
        <div className="grid max-w-3xl gap-2 sm:pl-6">
          <p className="whitespace-pre-wrap text-ink-2">
            <span className="text-xs text-ink-3">To the student: </span>
            {detail.commentStudent || "—"}
          </p>
          {answers.length > 0 && (
            <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-0.5 text-xs">
              {/* String(): a JSON column, so a stray non-string value renders instead of breaking the page */}
              {answers.map(([q, a]) => (
                <div key={q} className="contents">
                  <dt className="text-ink-2">{q}</dt>
                  <dd className="text-right font-medium">{String(a)}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      </td>
    </tr>
  );
}

/** The rows of /queue/history; a row with details opens in place (a disclosure button), the rest stay plain. */
export function HistoryRows({ items, showGrader }: { items: HistoryItem[]; showGrader: boolean }) {
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const toggle = (id: number) => setOpen((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set([...s, id])));
  const columns = showGrader ? 6 : 5;
  return (
    <tbody>
      {items.map((r) => {
        const expanded = open.has(r.id);
        const detailId = `past-grading-${r.id}`;
        return (
          <Fragment key={r.id}>
            <Tr data-testid="history-row">
              <Td className="max-w-0 min-w-36 sm:max-w-none">
                <div className="flex items-start gap-1.5">
                  {r.detail ? (
                    <button
                      type="button"
                      aria-expanded={expanded}
                      aria-controls={detailId}
                      aria-label={`Answers and comment: ${r.studentName}, ${r.taskTitle}`}
                      onClick={() => toggle(r.id)}
                      className="-ml-1 grid size-6 shrink-0 place-items-center rounded-[var(--control-radius)] text-ink-3 hover:bg-sunken hover:text-ink focus-visible:outline-2 focus-visible:outline-focus"
                    >
                      <ChevronRight className={cn("size-4 transition-transform", expanded && "rotate-90")} aria-hidden />
                    </button>
                  ) : (
                    <span className="-ml-1 size-6 shrink-0" aria-hidden />
                  )}
                  <div className="min-w-0">
                    {r.href ? (
                      <Link href={r.href} className="block truncate font-medium hover:underline">
                        {r.studentName}
                      </Link>
                    ) : (
                      <span className="block truncate font-medium">{r.studentName}</span>
                    )}
                    <span className="block font-mono text-xs text-ink-3 sm:truncate">
                      {r.studentCode ?? "no code"}
                      <span className="sm:hidden">
                        {" · "}
                        {r.taskTitle} · {r.whenText}
                      </span>
                    </span>
                  </div>
                </div>
              </Td>
              <Td className="hidden whitespace-nowrap sm:table-cell">{r.taskTitle}</Td>
              <Td className="text-right whitespace-nowrap">
                <span className="font-mono font-semibold tabular-nums">{fmtGrade(r.grade)}</span>
                {!r.latest && <span className="block text-xs text-ink-3">earlier</span>}
              </Td>
              <Td className="hidden font-mono text-xs whitespace-nowrap text-ink-2 sm:table-cell">{r.whenText}</Td>
              {showGrader && <Td className="hidden max-w-48 truncate text-ink-2 md:table-cell">{r.graderName}</Td>}
              <Td className="hidden md:table-cell">
                <span className="inline-flex h-[var(--chip-h)] items-center rounded-[var(--chip-radius)] border border-rule bg-sunken px-1.5 text-xs whitespace-nowrap text-ink-2">
                  {SOURCE[r.source]}
                </span>
              </Td>
            </Tr>
            {r.detail && expanded && <Detail id={detailId} detail={r.detail} colSpan={columns} />}
          </Fragment>
        );
      })}
    </tbody>
  );
}
