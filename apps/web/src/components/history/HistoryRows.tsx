"use client";

import { ArrowRight, ChevronRight } from "lucide-react";
import Link from "next/link";
import { Fragment, useState } from "react";
import { Td, Tr } from "@/components/data/DataTable";
import { formatDelta } from "@/lib/grades/score";
import type { PastGradingDetail } from "@/lib/history/responses/details";
import type { PastGradingRow } from "@/lib/history/responses/past-summary";
import { STATUS_LABEL } from "@/lib/history/status";
import { cn } from "@/lib/utils";
import { fmtGrade } from "./format";
import { SourceBadge, StatusBadge, TestBadge } from "./status-style";

/** A table row as the page hands it over: the date already formatted, the link only when the review page would open. */
export type HistoryItem = PastGradingRow & {
  whenText: string;
  /** The student's review page, or null when the viewer could not open it (not allocated to them any more). */
  href: string | null;
  /** What the student was told: only on rows the viewer may read (their own; admins any). */
  detail: PastGradingDetail | null;
};

function SheetDetail({ detail }: { detail: Extract<PastGradingDetail, { kind: "sheet" }> }) {
  const answers = Object.entries(detail.answers);
  return (
    <>
      <p className="whitespace-pre-wrap text-ink-2">
        <span className="text-xs text-ink-3">To the student: </span>
        {detail.commentStudent || "No comment"}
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
    </>
  );
}

function AppDetail({ detail, href }: { detail: Extract<PastGradingDetail, { kind: "app" }>; href: string | null }) {
  return (
    <>
      <p className="whitespace-pre-wrap text-ink-2">
        <span className="text-xs text-ink-3">To the student: </span>
        {detail.commentStudent || "No comment"}
      </p>
      {detail.adjustments.length > 0 && (
        <ul aria-label="Adjustments" className="grid gap-0.5 text-xs">
          {detail.adjustments.map((a, i) => (
            <li key={i} className="flex gap-2">
              <span className="w-12 shrink-0 text-right font-mono font-semibold tabular-nums">{formatDelta(a.points)}</span>
              <span className="text-ink-2">{a.kind === "late_penalty" ? `Late penalty: ${a.reason}` : a.reason}</span>
            </li>
          ))}
        </ul>
      )}
      {detail.override && (
        <p className="text-xs text-ink-2">
          <span className="text-ink-3">Final score set to </span>
          <span className="font-mono font-semibold text-ink tabular-nums">{fmtGrade(detail.override.value)}</span>
          <span className="text-ink-3">: </span>
          {detail.override.reason}
        </p>
      )}
      {href && (
        <Link href={href} className="group inline-flex w-fit items-center gap-1 text-xs font-medium text-accent hover:underline">
          Open the grade
          <ArrowRight className="size-3.5 transition-transform group-hover:translate-x-0.5" aria-hidden />
        </Link>
      )}
    </>
  );
}

function Detail({ id, item, colSpan }: { id: string; item: HistoryItem & { detail: PastGradingDetail }; colSpan: number }) {
  return (
    <tr id={id} className="bg-sunken/60">
      <td colSpan={colSpan} className="border-b border-rule px-5 py-3 text-[0.8125rem]">
        <div className="grid max-w-3xl gap-2 sm:pl-6">{item.detail.kind === "app" ? <AppDetail detail={item.detail} href={item.href} /> : <SheetDetail detail={item.detail} />}</div>
      </td>
    </tr>
  );
}

const hasDetail = (r: HistoryItem): r is HistoryItem & { detail: PastGradingDetail } => r.detail !== null;

/** The rows of /queue/history; a row with details opens in place (a disclosure button), the rest stay plain. */
export function HistoryRows({ items, showGrader }: { items: HistoryItem[]; showGrader: boolean }) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string) => setOpen((s) => (s.has(key) ? new Set([...s].filter((x) => x !== key)) : new Set([...s, key])));
  const columns = showGrader ? 7 : 6;
  return (
    <tbody>
      {items.map((r) => {
        const expanded = open.has(r.key);
        const detailId = `past-grading-${r.key.replace(/[^a-z0-9]/gi, "-")}`;
        return (
          <Fragment key={r.key}>
            <Tr data-testid="history-row" data-source={r.source}>
              <Td className="max-w-0 min-w-36 sm:max-w-none">
                <div className="flex items-start gap-1.5">
                  {hasDetail(r) ? (
                    <button
                      type="button"
                      aria-expanded={expanded}
                      aria-controls={detailId}
                      aria-label={`${r.detail.kind === "app" ? "Comment and adjustments" : "Answers and comment"}: ${r.studentName}, ${r.taskTitle}`}
                      onClick={() => toggle(r.key)}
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
                        {r.status && ` · ${STATUS_LABEL[r.status]}`}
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
              <Td className="hidden sm:table-cell">
                <span className="flex flex-wrap items-center gap-1">
                  {r.status ? <StatusBadge status={r.status} /> : <span className="text-xs text-ink-3">No review in the app</span>}
                  {r.isTest && <TestBadge />}
                </span>
              </Td>
              <Td className="hidden font-mono text-xs whitespace-nowrap text-ink-2 sm:table-cell">{r.whenText}</Td>
              {showGrader && <Td className="hidden max-w-48 truncate text-ink-2 md:table-cell">{r.graderName}</Td>}
              <Td className="hidden md:table-cell">
                <SourceBadge source={r.source} />
              </Td>
            </Tr>
            {hasDetail(r) && expanded && <Detail id={detailId} item={r} colSpan={columns} />}
          </Fragment>
        );
      })}
    </tbody>
  );
}
