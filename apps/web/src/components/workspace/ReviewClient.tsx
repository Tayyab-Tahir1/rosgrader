"use client";

import { type ReactNode, useCallback, useMemo, useState } from "react";
import type { AiHostConfig } from "@/components/ai/types";
import type { Answers, Rubric } from "@/lib/rubrics/model";
import type { AutoAnswers } from "@/lib/rubrics/sheet";
import { CompareDialog } from "@/components/similarity/CompareDialog";
import { CopyButtonChip } from "@/components/similarity/CopyChip";
import { type CompareRequest, MAX_COLUMNS_PEERS, strongestPeers } from "@/components/similarity/types";
import { bestFile } from "@/lib/checker-client/regions";
import { ReviewShell, type ReviewShellProps } from "./ReviewShell";
import { SheetHost, type SubmitResult } from "./SheetHost";
import type { WsEvidence } from "./types";
import type { StudentCodeAssist } from "@/components/rubric/StudentCodeField";

export interface ReviewSheet {
  rubric: Rubric;
  versionId: number;
  /** S53: the task's maximum (at most 100), for the sheet's shown total. */
  scoreCap?: number;
  initialAnswers: Answers;
  initialLayout: "panel" | "full";
  autoAnswers: AutoAnswers;
  /** unit key → first evidence of its checks (clicking the sheet's evidence opens it). */
  evidenceByKey: Record<string, WsEvidence>;
  lockedKeys: string[];
  mode: "view" | "complete";
  submittedInfo?: ReactNode;
  /** The grade was made with an older sheet version than the task's assigned one. */
  notice?: string | null;
  canResubmit: boolean;
  reviewerEdit?: boolean;
  banner?: ReactNode;
  toSheet: boolean;
  nextHref: string | null;
  commentSnippets: string[];
  ai?: AiHostConfig;
  /** S44: the Student item is editable while grading. */
  studentCode?: StudentCodeAssist;
  saveDraft: (answers: Answers) => Promise<{ ok?: boolean; error?: string }>;
  submit: (answers: Answers, versionId: number, confirmResubmit: boolean) => Promise<SubmitResult>;
}

/** The review workspace with the grading sheet in the side panel, or full width (the sheet's layout toggle). */
export function ReviewClient({ shell, sheet, panelExtra }: { shell: Omit<ReviewShellProps, "panel" | "fullSheet" | "focus" | "onCompare">; sheet: ReviewSheet | null; panelExtra: ReactNode }) {
  const [focus, setFocus] = useState<{ path: string; line: number | null; seq: number } | null>(null);
  const [compare, setCompare] = useState<(CompareRequest & { seq: number }) | null>(null);
  const [compareOpen, setCompareOpen] = useState(false);
  const onCompare = useCallback((request: CompareRequest) => {
    setCompare((c) => ({ ...request, seq: (c?.seq ?? 0) + 1 }));
    setCompareOpen(true);
  }, []);

  const similar = useMemo(() => shell.analysis.similarity.filter((s) => s.level !== "none" && !s.stale), [shell.analysis.similarity]);
  const copyChip =
    similar.length > 0 ? (
      <CopyButtonChip
        key="copy-chip"
        students={similar.length}
        strong={similar.some((s) => s.level === "strong")}
        onClick={() => {
          const file = bestFile(similar);
          if (file) onCompare({ peers: strongestPeers(similar, MAX_COLUMNS_PEERS).map((s) => s.studentId), file, line: null });
        }}
      />
    ) : null;
  const dialog = (
    <CompareDialog
      open={compareOpen}
      onOpenChange={setCompareOpen}
      base={shell.base}
      candidates={similar}
      initial={compare}
      fullPageHref={compare ? `${shell.base}/compare?peers=${compare.peers.join(",")}&file=${encodeURIComponent(compare.file)}` : undefined}
    />
  );

  if (!sheet) {
    return (
      <>
        <ReviewShell {...shell} panel={panelExtra} onCompare={onCompare} />
        {dialog}
      </>
    );
  }
  return (
    <SheetHost
      {...sheet}
      copyChip={copyChip}
      onEvidence={(key) => {
        const e = sheet.evidenceByKey[key];
        if (e) setFocus((f) => ({ path: e.path, line: e.line, seq: (f?.seq ?? 0) + 1 }));
      }}
    >
      {(node, layout) => (
        <>
          <ReviewShell
            {...shell}
            focus={focus}
            onCompare={onCompare}
            panel={
              <>
                {panelExtra}
                {layout === "panel" && <div className="border-t border-rule">{node}</div>}
              </>
            }
            fullSheet={layout === "full" ? <div className="mx-auto max-w-4xl px-5 py-6">{node}</div> : undefined}
          />
          {dialog}
        </>
      )}
    </SheetHost>
  );
}

